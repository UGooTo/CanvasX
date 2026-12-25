/** AI 对话中心 · 「+」菜单 5 项 + 专家/技能选择 + 附件条（P3）。
 *
 * 文件选择走 HTML input（多选文件 / 文件夹 webkitdirectory），前端读为 base64
 * 再上传——零新增 Rust 依赖，守住「前端不出现 URL」红线。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { listExperts, listSkills, uploadAttachment } from './api'
import type { ChatAttachment, Expert, Skill } from '../types'
import { BATCH_WORKSPACES } from '../batch/workspaces'

const IMG = ['png', 'jpg', 'jpeg', 'webp', 'gif']
const DOC = ['pdf', 'docx', 'xlsx', 'txt', 'md', 'csv']
const ACCEPT = [...IMG, ...DOC].map(e => `.${e}`).join(',')

function readAsBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(new Error('读取文件失败'))
    r.readAsDataURL(f)
  })
}

function extOf(name: string): string {
  return (name.split('.').pop() || '').toLowerCase()
}

function mimeOf(name: string): string {
  const e = extOf(name)
  if (IMG.includes(e)) return `image/${e === 'jpg' ? 'jpeg' : e}`
  if (e === 'pdf') return 'application/pdf'
  if (e === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  if (e === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  return 'text/plain'
}

/* ── ＋ 菜单（含专家 / 技能右侧二级菜单） ── */
export function PlusMenu({
  onClose, onAddFile, onAddFolder, onOpenHistory,
  experts, skills, activeExpert, activeSkills, onPickExpert, onToggleSkill,
  batchSupported, activeBatchModule, onPickBatchModule,
}: {
  onClose: () => void
  onAddFile: () => void
  onAddFolder: () => void
  onOpenHistory: () => void
  experts: Expert[]
  skills: Skill[]
  activeExpert: string
  activeSkills: string[]
  onPickExpert: (id: string) => void
  onToggleSkill: (id: string) => void
  batchSupported: string[]
  activeBatchModule?: string
  onPickBatchModule: (id: string) => void
}) {
  const [sub, setSub] = useState<'expert' | 'skill' | 'batch' | null>(null)
  const toggleSub = (next: 'expert' | 'skill' | 'batch') => setSub(prev => (prev === next ? null : next))
  return (
    <div className="plus-mask" onClick={onClose}>
      <div className="plus-menu" onClick={e => e.stopPropagation()}>
        <button className="plus-item" onClick={() => { onAddFile(); onClose() }}>
          <span className="ico">📎</span><span className="plus-label">添加本地文件</span>
        </button>
        <div className="plus-divider" role="separator" />
        <button className="plus-item" onClick={() => { onAddFolder(); onClose() }}>
          <span className="ico">📁</span><span className="plus-label">选择本地文件夹</span>
        </button>
        <div className="plus-divider" role="separator" />

        <div className="plus-sub-wrap">
          <button
            className={`plus-item has-sub ${sub === 'batch' ? 'open' : ''}`}
            aria-expanded={sub === 'batch'}
            onClick={() => toggleSub('batch')}
          >
            <span className="ico">📦</span><span className="plus-label">添加批量任务</span>
            <span className="plus-caret">›</span>
          </button>
          {sub === 'batch' && (
            <div className="plus-submenu plus-mode-submenu" onClick={e => e.stopPropagation()}>
              <div className="plus-subtitle">选择批量任务模块</div>
              {BATCH_WORKSPACES.map(w => {
                const supported = batchSupported.includes(w.id)
                const active = activeBatchModule === w.id
                return (
                  <button
                    key={w.id}
                    className={`plus-item plus-subitem ${active ? 'on' : ''} ${supported ? '' : 'disabled'}`}
                    disabled={!supported}
                    title={supported ? w.desc : '该模块的对话自动批量即将支持，请先到批量任务台使用'}
                    onClick={() => { if (supported) { onPickBatchModule(w.id); onClose() } }}
                  >
                    <span className="ico"><w.Icon size={18} /></span>
                    <div className="plus-subtext">
                      <b>{w.label}{!supported && <span className="plus-mode-tag">即将支持</span>}</b>
                      <small>{w.desc}</small>
                    </div>
                    {active && supported && <span className="plus-check">✓</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className="plus-divider" role="separator" />

        <div className="plus-sub-wrap">
          <button
            className={`plus-item has-sub ${sub === 'expert' ? 'open' : ''}`}
            aria-expanded={sub === 'expert'}
            onClick={() => toggleSub('expert')}
          >
            <span className="ico">🎨</span><span className="plus-label">添加专家</span>
            <span className="plus-caret">›</span>
          </button>
          {sub === 'expert' && (
            <div className="plus-submenu" onClick={e => e.stopPropagation()}>
              <div className="plus-subtitle">选择专家</div>
              {experts.length === 0 ? (
                <div className="plus-subempty">暂无专家</div>
              ) : experts.map(e => (
                <button
                  key={e.id}
                  className={`plus-item plus-subitem ${activeExpert === e.id ? 'on' : ''}`}
                  onClick={() => { onPickExpert(e.id); onClose() }}
                >
                  <span className="ico">{e.emoji}</span>
                  <div className="plus-subtext">
                    <b>{e.name}</b>
                    <small>{e.skills.join(' · ')}</small>
                  </div>
                  {activeExpert === e.id && <span className="plus-check">✓</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="plus-divider" role="separator" />
        <div className="plus-sub-wrap">
          <button
            className={`plus-item has-sub ${sub === 'skill' ? 'open' : ''}`}
            aria-expanded={sub === 'skill'}
            onClick={() => toggleSub('skill')}
          >
            <span className="ico">🧩</span><span className="plus-label">添加技能</span>
            <span className="plus-caret">›</span>
          </button>
          {sub === 'skill' && (
            <div className="plus-submenu plus-submenu-wide" onClick={e => e.stopPropagation()}>
              <div className="plus-subtitle">添加技能（可多选）</div>
              {skills.length === 0 ? (
                <div className="plus-subempty">暂无技能</div>
              ) : skills.map(s => {
                const on = activeSkills.includes(s.id)
                return (
                  <button
                    key={s.id}
                    className={`plus-item plus-subitem ${on ? 'on' : ''}`}
                    title={s.desc}
                    onClick={() => onToggleSkill(s.id)}
                  >
                    <span className={`plus-checkbox ${on ? 'on' : ''}`}>{on ? '✓' : ''}</span>
                    <div className="plus-subtext">
                      <b>{s.name}</b>
                      <small>{s.desc}</small>
                    </div>
                  </button>
                )
              })}
              <div className="plus-subfoot">
                <span className="muted small">点击切换，可多选</span>
                <button className="plus-done" onClick={onClose}>完成</button>
              </div>
            </div>
          )}
        </div>

        <div className="plus-divider" role="separator" />
        <button className="plus-item" onClick={() => { onOpenHistory(); onClose() }}>
          <span className="ico">🕘</span><span className="plus-label">添加历史对话</span>
        </button>
      </div>
    </div>
  )
}

/* ── 专家选择 chips ── */
export function ExpertPicker({ active, onPick, onClose }: {
  active: string
  onPick: (id: string) => void
  onClose: () => void
}) {
  const [experts, setExperts] = useState<Expert[]>([])
  useEffect(() => { void listExperts().then(setExperts).catch(() => {}) }, [])
  return (
    <div className="picker-mask" onClick={onClose}>
      <div className="picker" onClick={e => e.stopPropagation()}>
        <div className="picker-title">选择专家</div>
        {experts.map(e => (
          <button key={e.id} className={`picker-item ${active === e.id ? 'on' : ''}`}
            onClick={() => { onPick(active === e.id ? '' : e.id); onClose() }}>
            <span className="ico">{e.emoji}</span>
            <div><b>{e.name}</b><div className="muted small">{e.skills.join(' · ')}</div></div>
          </button>
        ))}
      </div>
    </div>
  )
}

/* ── 技能勾选 ── */
export function SkillPicker({ active, onToggle, onClose }: {
  active: string[]
  onToggle: (id: string) => void
  onClose: () => void
}) {
  const [skills, setSkills] = useState<Skill[]>([])
  useEffect(() => { void listSkills().then(setSkills).catch(() => {}) }, [])
  return (
    <div className="picker-mask" onClick={onClose}>
      <div className="picker" onClick={e => e.stopPropagation()}>
        <div className="picker-title">添加技能</div>
        {skills.map(s => (
          <label key={s.id} className="picker-item">
            <input type="checkbox" checked={active.includes(s.id)} onChange={() => onToggle(s.id)} />
            <div><b>{s.name}</b><div className="muted small">{s.desc}</div></div>
          </label>
        ))}
      </div>
    </div>
  )
}

/* ── 附件卡片条 ── */
export function AttachmentBar({ attachments, onRemove, onAnalyze }: {
  attachments: ChatAttachment[]
  onRemove: (id: string) => void
  onAnalyze?: (id: string, kind: string) => void
}) {
  if (!attachments.length) return null
  return (
    <div className="attach-bar">
      {attachments.map(a => (
        <div key={a.id} className="attach-card" title={a.summary ? `${a.name}\n${a.summary}` : a.name}
          onClick={() => !a.summary && onAnalyze?.(a.id, a.kind)}>
          {a.kind === 'image' ? '🖼' : '📄'}
          <span className="attach-name">{a.name}</span>
          {a.summary ? <span className="attach-tag">已解析</span> : <span className="attach-tag attach-ask">点击分析</span>}
          <button className="attach-del" onClick={e => { e.stopPropagation(); onRemove(a.id) }}>×</button>
        </div>
      ))}
    </div>
  )
}

/* ── 组合 Hook：管理附件 + 文件/文件夹选择 ── */
export function useAttachmentState(cid: string, onUploaded?: (a: ChatAttachment) => void | Promise<void>) {
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)

  const uploadFiles = useCallback(async (files: File[]) => {
    if (!files.length) return
    setBusy(true); setErr('')
    try {
      for (const f of files) {
        const e = extOf(f.name)
        if (!IMG.includes(e) && !DOC.includes(e)) continue
        if (f.size > 64 * 1024 * 1024) { setErr(`${f.name} 超过 64MB，已跳过`); continue }
        const b64 = await readAsBase64(f)
        const a = await uploadAttachment(cid, f.name, mimeOf(f.name), b64)
        setAttachments(prev => [...prev, a])
        try { await onUploaded?.(a) } catch (e) { setErr(String((e as Error).message || e)) }
      }
    } catch (e) { setErr(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }, [cid])

  const addFile = useCallback(() => { fileInput.current?.click() }, [])
  const addFolder = useCallback(() => { folderInput.current?.click() }, [])

  const remove = useCallback((id: string) => {
    setAttachments(prev => prev.filter(a => a.id !== id))
  }, [])

  const filePicker = (
    <>
      <input ref={fileInput} type="file" multiple accept={ACCEPT} style={{ display: 'none' }}
        onChange={e => { const fs = Array.from(e.target.files || []); void uploadFiles(fs); e.target.value = '' }} />
      <input ref={folderInput} type="file" multiple webkitdirectory="" style={{ display: 'none' }}
        onChange={e => {
          const fs = Array.from(e.target.files || [])
            .filter(f => { const x = extOf(f.name); return IMG.includes(x) || DOC.includes(x) })
            .slice(0, 50) // 单次目录导入上限 50，防超量
          void uploadFiles(fs); e.target.value = ''
        }} />
    </>
  )

  return { attachments, busy, err, addFile, addFolder, remove, filePicker, setAttachments, setErr }
}
