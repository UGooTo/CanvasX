/**
 * 开发者中心（P4）：DeepSeek/WorkBuddy Harness 语义的「表单向导 + 外部协作简报」。
 *
 * 决策（docs/12 §P4）：应用内不调大模型生成代码。因此这里不做 DeepSeek 运行时握手，
 * 而是把「读规范 → 写文件 → validate → install」落地为两条路径：
 *   1. 表单向导：填插件信息 + 节点 → POST /plugins/dev/scaffold（生成三件套 JSON 并校验）
 *      → 展示 checks → 确认后 POST /plugins/install。
 *   2. 复制开发简报：把 guide + starterFiles + 当前需求拼成一段文本，交给外部 WorkBuddy
 *      生成插件包后回贴到「导入插件」面板。
 */
import { useMemo, useState } from 'react'
import { api } from '../api/client'
import { invalidateRegistry } from './registry'

type Check = { id: string; level: 'pass' | 'fail'; label: string; detail: string }

const CAPABILITIES = [
  { value: 'image_sync', label: '图像（同步出图）', out: 'media.image[]' },
  { value: 'image_async', label: '图像（异步任务）', out: 'media.image[]' },
  { value: 'video_async', label: '视频（异步任务）', out: 'media.video' },
  { value: 'audio', label: '音频（TTS）', out: 'media.audio' },
  { value: 'chat', label: '文本（LLM）', out: 'text' },
]

type NodeDraft = {
  name: string
  title: string
  description: string
  capability: string
  promptTemplate: string
}

export default function DevWizard() {
  const [pluginId, setPluginId] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [author, setAuthor] = useState('')
  const [category, setCategory] = useState('插件/通用')
  const [nodes, setNodes] = useState<NodeDraft[]>([emptyNode()])

  const [scaffold, setScaffold] = useState<{ files: Record<string, string>; checks: Check[]; digest: { sha256: string } } | null>(null)
  const [ok, setOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [banner, setBanner] = useState('')

  function emptyNode(): NodeDraft {
    return { name: 'gen', title: '生成', description: '', capability: 'image_sync', promptTemplate: '{{text}}' }
  }

  const patchNode = (i: number, patch: Partial<NodeDraft>) =>
    setNodes(ns => ns.map((n, j) => (j === i ? { ...n, ...patch } : n)))

  const addNode = () => setNodes(ns => [...ns, emptyNode()])
  const removeNode = (i: number) => setNodes(ns => ns.filter((_, j) => j !== i))

  const brief = useMemo(() => {
    const ns = nodes.filter(n => n.name.trim()).map(n =>
      `- ${n.title || n.name}（type ${pluginId || '<pluginId>'}.${n.name}，${CAPABILITIES.find(c => c.value === n.capability)?.label || n.capability}）`).join('\n')
    return `我想做一个 CanvasX 插件（cx-plugin/v1）。\n\n插件 id：${pluginId || '（待定，须匹配 ^[a-z][a-z0-9-]{2,40}$）'}\n插件名称：${name || '（待定）'}\n说明：${description || '（无）'}\n\n需要包含的节点：\n${ns || '（无）'}\n\n请读取插件开发协议（/plugins/dev/docs 的 guide 与 starterFiles），生成 cx-plugin.json / cx-nodes.json / cx-templates.json 三份文件，通过 /plugins/validate 校验通过后交给我导入。不要包含可执行代码、凭据或远程 URL。`
  }, [pluginId, name, description, nodes])

  const copyBrief = async () => {
    try {
      await navigator.clipboard.writeText(brief)
      setBanner('开发简报已复制到剪贴板，可在 WorkBuddy 中粘贴使用。')
    } catch {
      setBanner('复制失败，请手动选中文本框内容复制。')
    }
  }

  const generate = async () => {
    setBusy(true); setErr(''); setBanner(''); setScaffold(null); setOk(false)
    try {
      const r = await api.post<{ files: Record<string, string>; ok: boolean; checks: Check[]; digest: { sha256: string } }>(
        '/plugins/dev/scaffold',
        { pluginId, name, description, author, category, nodes: nodes.filter(n => n.name.trim()) },
      )
      setScaffold(r)
      setOk(r.ok)
      if (!r.ok) setErr('生成的插件包未通过校验，请按下方 checks 提示修改后重新生成。')
    } catch (e) {
      setErr(String((e as Error).message || e))
    } finally { setBusy(false) }
  }

  const install = async () => {
    if (!scaffold) return
    if (!window.confirm('安装此插件？安装前会重新校验摘要，仅安装「共享插件」到当前账号。')) return
    setBusy(true); setErr('')
    try {
      await api.post('/plugins/install', { files: scaffold.files, sha256: scaffold.digest.sha256, confirm: true })
      invalidateRegistry()
      setBanner(`插件「${name || pluginId}」已安装，节点已进入画布菜单。`)
    } catch (e) {
      setErr(String((e as Error).message || e))
    } finally { setBusy(false) }
  }

  const passCount = scaffold ? scaffold.checks.filter(c => c.level === 'pass').length : 0

  return (
    <div className="dev-wizard">
      {/* Harness hero（对齐总纲 5.1 结构，文案替换为 WorkBuddy × Canvas） */}
      <section className="card hero">
        <div className="eyebrow">WORKBUDDY × CANVAS · 插件开发</div>
        <h2>说需求，WorkBuddy 帮你写画布插件。</h2>
        <p className="muted">读规范 · 生成源码 · 校验修复 · 确认安装 —— 一条声明式 JSON 包，装进来就是画布上的一类新节点。</p>
        <div className="row tight" style={{ marginTop: 10 }}>
          <span className="badge">读规范</span>
          <span className="badge">生成源码</span>
          <span className="badge">校验修复</span>
          <span className="badge">确认安装</span>
        </div>
      </section>

      {banner && <div className="alert">{banner}</div>}
      {err && <div className="cx-err">{err}</div>}

      {/* 表单向导 */}
      <section className="card">
        <h2>表单向导（不写代码，3 分钟装出一个节点）</h2>
        <p className="muted small">填好插件信息与节点，点「生成并校验」直接产出三件套 JSON；也可复制「开发简报」交给外部 WorkBuddy 生成后回贴导入。</p>

        <div className="dev-grid">
          <div className="field">
            <label className="label">插件 id</label>
            <input className="input" value={pluginId} onChange={e => setPluginId(e.target.value)}
              placeholder="my-plugin（小写字母/数字/连字符，3–40 位）" />
          </div>
          <div className="field">
            <label className="label">插件名称</label>
            <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="我的插件" />
          </div>
        </div>
        <div className="dev-grid">
          <div className="field">
            <label className="label">说明</label>
            <input className="input" value={description} onChange={e => setDescription(e.target.value)} placeholder="这个插件做什么" />
          </div>
          <div className="field">
            <label className="label">作者</label>
            <input className="input" value={author} onChange={e => setAuthor(e.target.value)} placeholder="CanvasX" />
          </div>
        </div>
        <div className="field">
          <label className="label">分类</label>
          <input className="input" value={category} onChange={e => setCategory(e.target.value)} placeholder="插件/通用" />
        </div>

        <div className="divider" />

        <div className="label">节点（{nodes.length}）</div>
        <div className="dev-nodes">
          {nodes.map((n, i) => (
            <div className="dev-node" key={i}>
              <div className="row tight" style={{ justifyContent: 'space-between' }}>
                <b className="small">节点 #{i + 1}</b>
                {nodes.length > 1 && (
                  <button className="btn" style={{ padding: '2px 8px' }} onClick={() => removeNode(i)}>移除</button>
                )}
              </div>
              <div className="dev-grid">
                <div className="field">
                  <label className="label">type 后缀</label>
                  <input className="input" value={n.name} onChange={e => patchNode(i, { name: e.target.value })}
                    placeholder="gen（最终 type = {pluginId}.gen）" />
                </div>
                <div className="field">
                  <label className="label">标题</label>
                  <input className="input" value={n.title} onChange={e => patchNode(i, { title: e.target.value })} placeholder="生成" />
                </div>
              </div>
              <div className="field">
                <label className="label">描述</label>
                <input className="input" value={n.description} onChange={e => patchNode(i, { description: e.target.value })} placeholder="这个节点做什么" />
              </div>
              <div className="dev-grid">
                <div className="field">
                  <label className="label">能力（executor.capability）</label>
                  <select className="select" value={n.capability} onChange={e => patchNode(i, { capability: e.target.value })}>
                    {CAPABILITIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label className="label">提示词模板</label>
                  <input className="input" value={n.promptTemplate} onChange={e => patchNode(i, { promptTemplate: e.target.value })}
                    placeholder="{{text}}" />
                </div>
              </div>
              <div className="muted small">输入「text（提示词）」→ 输出「{CAPABILITIES.find(c => c.value === n.capability)?.out}」</div>
            </div>
          ))}
        </div>
        <div className="row tight" style={{ marginTop: 10 }}>
          <button className="btn" onClick={addNode}>+ 添加节点</button>
        </div>

        <div className="divider" />

        <div className="row tight">
          <button className="btn btn-primary" disabled={busy || !pluginId.trim()} onClick={() => void generate()}>
            {busy ? '生成中…' : '生成并校验'}
          </button>
          <button className="btn" onClick={() => void copyBrief()}>复制开发简报（交 WorkBuddy）</button>
        </div>
      </section>

      {/* 校验结果 */}
      {scaffold && (
        <section className="card">
          <h2>校验结果（{passCount}/{scaffold.checks.length} 通过）</h2>
          <div className="plugin-checks">
            {scaffold.checks.map(c => (
              <div key={c.id} className={`plugin-check ${c.level}`}>
                <span className="plugin-check-mark">{c.level === 'pass' ? '✓' : '×'}</span>
                <span className="plugin-check-label">{c.label}</span>
                {c.level === 'fail' && <span className="plugin-check-detail muted small">{c.detail}</span>}
              </div>
            ))}
          </div>
          {ok && (
            <button className="btn btn-primary" style={{ marginTop: 14 }} disabled={busy} onClick={() => void install()}>
              安装插件（需确认）
            </button>
          )}
        </section>
      )}

      {/* 开发简报（可复制的文本域） */}
      <section className="card">
        <h2>开发简报</h2>
        <p className="muted small">在 WorkBuddy 里粘贴下面内容，它会读取开发规范并生成插件包；生成后回到「导入插件」面板选目录导入即可。</p>
        <textarea className="input" readOnly value={brief} rows={8} style={{ fontFamily: 'var(--mono, monospace)', fontSize: 12 }} />
      </section>

      {/* 安全提示（对齐总纲 5.1） */}
      <section className="card" style={{ borderColor: 'var(--warn, #e6a23c)' }}>
        <div className="muted small">安装与更新需逐次确认。只处理本人的私有开发应用，不覆盖正式应用、不发布、不随系统预装。插件包为纯声明 JSON，不含可执行代码。</div>
      </section>
    </div>
  )
}
