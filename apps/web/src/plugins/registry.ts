/**
 * 插件注册表前端层：加载 sidecar /plugins/registry 快照并做单例缓存。
 *
 * 只做「读取 + 合并查询」，不涉及写操作（安装/启停走 api/plugins 端点）。
 */
import { api } from '../api/client'

/** 插件节点定义（与 sidecar models.NodeDef 对齐，另加 _pluginId 溯源） */
export interface PluginNodeDef {
  type: string
  title: string
  category: string
  description: string
  icon: string
  defaultSize: { width: number; height: number }
  inputs: { id: string; title: string; type: string; required?: boolean; multiple?: boolean }[]
  outputs: { id: string; title: string; type: string; multiple?: boolean }[]
  params: {
    type?: string
    properties?: Record<string, Record<string, unknown>>
    required?: string[]
    additionalProperties?: boolean
  }
  executor: {
    type: 'gateway' | 'app-bridge'
    capability?: string
    promptTemplate?: string
    outputPort?: string
    fields?: string[]
    /** app-bridge（iframe 沙箱）内联 HTML，默认关闭，仅沙箱开启时由后端放行 */
    sandboxHtml?: string
    /** app-bridge storage 桥开关（storage.get/set/delete/list），需 host-call 时置 true */
    storage?: boolean
  }
  operations: {
    id: string
    title?: string
    kind?: string
    sideEffect?: 'none' | 'local' | 'external' | 'paid'
    risk?: 'low' | 'medium' | 'high'
    idempotency?: string
    confirmation?: 'never' | 'on-ambiguity' | 'on-risk' | 'always'
  }[]
  _pluginId?: string
}

/** 插件模板定义（与 sidecar 对齐，另加 _pluginId） */
export interface PluginTemplate {
  id: string
  title: string
  description?: string
  nodes: { ref: string; nodeType: string; x: number; y: number; params?: Record<string, unknown> }[]
  edges: { from: string; to: string; fromPort?: string; toPort?: string }[]
  _pluginId?: string
}

interface RegistrySnapshot {
  rev: number
  nodes: PluginNodeDef[]
  templates: PluginTemplate[]
  plugins: { id: string; name: string; version: string }[]
}

let _snap: RegistrySnapshot | null = null
let _etag = ''
let _loading: Promise<RegistrySnapshot> | null = null

/** 拉取插件注册表快照（带 ETag，命中 304 用缓存）。 */
export function loadRegistry(force = false): Promise<RegistrySnapshot> {
  if (!force && _snap) return Promise.resolve(_snap)
  if (_loading) return _loading
  _loading = (async () => {
    // client.ts 的 call 对 304 会抛错（后端无 body），这里直接 GET 不做 ETag 复用，
    // 用快照内的 rev 做前端是否重载判断即可。
    const r = await api.get<RegistrySnapshot>('/plugins/registry')
    _snap = r
    _loading = null
    return r
  })()
  return _loading
}

/** 重置缓存（插件启停/安装后由 UI 调用，下次 loadRegistry 重新拉取）。 */
export function invalidateRegistry() {
  _snap = null
  _etag = ''
}

/** 按 nodeType 查插件节点定义；未命中返回 undefined。 */
export function pluginSpec(nodeType: string): PluginNodeDef | undefined {
  return _snap?.nodes.find(n => n.type === nodeType)
}

/** 全部插件节点定义。 */
export function pluginSpecs(): PluginNodeDef[] {
  return _snap?.nodes ?? []
}

/** 全部插件模板。 */
export function pluginTemplates(): PluginTemplate[] {
  return _snap?.templates ?? []
}

/** 按模板 id 查模板。 */
export function pluginTemplate(id: string): PluginTemplate | undefined {
  return _snap?.templates.find(t => t.id === id)
}
