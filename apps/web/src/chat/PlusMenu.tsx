/** AI 对话中心 · 「+」菜单 5 项 + 专家/技能选择 + 附件条（P3）。
 *
 * 文件选择走 HTML input（多选文件 / 文件夹 webkitdirectory），前端读为 base64
 * 再上传——零新增 Rust 依赖，守住「前端不出现 URL」红线。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { listExperts, listSkills, uploadAttachment } from './api'
import type { ChatAttachment, Expert, Skill } from '../types'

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

/* ── ＋ 菜单 ── */
export function PlusMenu({ onClose, onAddFile, onAddFolder, onOpenHistory, onOpenExperts, onOpenSkills }: {
  onClose: () => void
  onAddFile: () => void
  onAddFolder: () => void
  onOpenHistory: () => void
  onOpenExperts: () => void
  onOpenSkills: () => void
}) {
  return (
    <div className="plus-mask" onClick={onClose}>
      <div className="plus-menu" onClick={e => e.stopPropagation()}>
        {[
          { ico: '📎', label: '添加文件', fn: onAddFile },
          { ico: '📁', label: '选择本地文件夹', fn: onAddFolder },
          { ico: '🎨', label: '添加贴纸设计专家', fn: onOpenExperts },
          { ico: '🧩', label: '添加技能', fn: onOpenSkills },
          { ico: '🕘', label: '添加历史对话', fn: onOpenHistory },
        ].map(it => (
          <button key={it.label} className="plus-item" onClick={() => { it.fn(); onClose() }}>
            <span className="ico">{it.ico}</span>{it.label}
          </button>
        ))}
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
export function useAttachmentState(cid: string) {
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
