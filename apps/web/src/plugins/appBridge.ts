/**
 * app-bridge iframe 沙箱运行器（P6，默认关闭）。
 *
 * 安全契约（与 docs/12 P6 前置条件一致）：
 *  - 沙箱代码内联为 `sandboxHtml`（不放开 .html 白名单），不落盘、不进安装目录白名单；
 *  - iframe `sandbox="allow-scripts"`：独立不透明源（origin=null），无 cookie/存储/同源、
 *    无 allow-same-origin（不能逃逸到宿主上下文）；
 *  - 只允许 postMessage 单一协议（无网络、无 IPC、无任意 host-call）：
 *      plugin:execute     （宿主→沙箱）投递输入
 *      plugin:result      （沙箱→宿主）返回结果
 *      plugin:cancel      （宿主→沙箱）请求中止
 *      plugin:host-call   （沙箱→宿主）storage.get/set/delete/list（仅 executor.storage=true 时）
 *      plugin:host-result （宿主→沙箱）storage 桥回执
 *  - 超时 30s 或取消 → 强制移除 iframe 杀进程。
 */
import { api } from '../api/client'
import { pickImages, pickText } from '../canvas/graph'

export interface AppBridgeInput {
  /** 上游文本（已拼接） */
  prompt: string
  /** 插件节点参数（params schema 驱动的键值） */
  params: Record<string, unknown>
  /** 上游参考图地址（http/dataURL） */
  images: string[]
}

export interface AppBridgeResult {
  images: string[]
  text: string
}

export interface AppBridgeOptions {
  sandboxHtml: string
  input: AppBridgeInput
  /** 插件 id（storage 桥落 plugin_data 用） */
  pluginId: string
  /** 是否开放 storage 桥（executor.storage === true） */
  storage: boolean
  /** 取消信号：宿主置 cancelled=true 即中止（发 plugin:cancel + 强杀 iframe） */
  cancelRef?: { cancelled: boolean }
}

const TIMEOUT_MS = 30_000

/** 在隔离 iframe 内执行沙箱 HTML，返回 { images, text }。 */
export function runAppBridge(opts: AppBridgeOptions): Promise<AppBridgeResult> {
  const { sandboxHtml, input, pluginId, storage, cancelRef } = opts
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    // 只给脚本执行权；不给 allow-same-origin → origin 为 null，无法访问宿主 DOM/存储/网络。
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden;'
    frame.srcdoc = sandboxHtml

    let settled = false
    const cleanup = () => {
      window.clearTimeout(timer)
      window.clearInterval(cancelWatch)
      window.removeEventListener('message', onMsg)
      if (frame.parentNode) frame.parentNode.removeChild(frame)
    }
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }
    const timer = window.setTimeout(() => {
      settle(() => reject(new Error('沙箱执行超时（30s），已强制终止')))
    }, TIMEOUT_MS)

    // 取消监视：宿主置 cancelled=true → 发 plugin:cancel → 强杀
    const cancelWatch = window.setInterval(() => {
      if (cancelRef?.cancelled && !settled) {
        try { frame.contentWindow?.postMessage({ type: 'plugin:cancel' }, '*') } catch { /* noop */ }
        settle(() => reject(new Error('已取消')))
      }
    }, 50)

    // storage 桥：把沙箱的 storage.* 映射到后端 plugin_data（按 userId 隔离）
    const handleHostCall = async (msg: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const op = typeof msg.operation === 'string' ? msg.operation : ''
      const key = typeof msg.key === 'string' ? msg.key : ''
      try {
        if (op === 'storage.get') {
          try {
            const r = await api.get<{ value: string }>(`/plugins/${pluginId}/data/${encodeURIComponent(key)}`)
            return { ok: true, value: r.value }
          } catch {
            return { ok: false, missing: true }
          }
        }
        if (op === 'storage.set') {
          await api.put(`/plugins/${pluginId}/data/${encodeURIComponent(key)}`, { value: String(msg.value ?? '') })
          return { ok: true }
        }
        if (op === 'storage.delete') {
          await api.del(`/plugins/${pluginId}/data/${encodeURIComponent(key)}`)
          return { ok: true }
        }
        if (op === 'storage.list') {
          const r = await api.get<{ items: { key: string; value: string }[] }>(`/plugins/${pluginId}/data`)
          return { ok: true, items: r.items }
        }
        return { ok: false, error: `未知 storage 操作：${op}` }
      } catch (e) {
        return { ok: false, error: String((e as Error).message || e) }
      }
    }

    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== frame.contentWindow) return
      const msg = ev.data
      if (!msg || typeof msg !== 'object') return

      // 沙箱 → 宿主：storage host-call 桥（仅 storage=true 开放）
      if (msg.type === 'plugin:host-call' && storage) {
        void handleHostCall(msg).then(reply => {
          try { frame.contentWindow?.postMessage({ type: 'plugin:host-result', requestId: msg.requestId, ...reply }, '*') } catch { /* noop */ }
        })
        return
      }

      if (msg.type !== 'plugin:result') return
      settle(() => {
        const p = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>
        const images = pickImages(p)
        const text = typeof p.text === 'string'
          ? p.text
          : images.length
            ? ''
            : (pickText(p) || JSON.stringify(p).slice(0, 400))
        resolve({ images, text })
      })
    }

    window.addEventListener('message', onMsg)
    frame.onload = () => {
      if (settled) return
      // 沙箱脚本在 <script> 顶部同步挂好监听后 onload 才触发，此时投递 execute 安全。
      frame.contentWindow?.postMessage({ type: 'plugin:execute', payload: input }, '*')
    }
    document.body.appendChild(frame)
  })
}
