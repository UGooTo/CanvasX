/**
 * 轻量 Markdown 渲染（应用内《一分钟上手指南》专用）。
 * 只信任仓库内文档：不使用 dangerouslySetInnerHTML，React 文本节点天然转义。
 * 支持：标题 / 段落 / 无序与有序列表 / 表格 / 引用 / 代码块 / 分隔线 / 行内代码 / 加粗 / 链接。
 */
import { Fragment, type ReactNode } from 'react'
import { shell } from '../api/client'

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g

function renderInline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  INLINE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = INLINE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    const k = `${key}-${m.index}`
    if (tok.startsWith('`') && tok.endsWith('`')) {
      out.push(<code key={k}>{tok.slice(1, -1)}</code>)
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      out.push(<strong key={k}>{tok.slice(2, -2)}</strong>)
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)
      if (!link) {
        out.push(tok)
      } else {
        const [, label, url] = link
        if (/^https?:\/\//i.test(url)) {
          out.push(
            <a key={k} className="gd-link" href={url}
              onClick={e => { e.preventDefault(); void shell.open(url) }}>{label}</a>,
          )
        } else {
          // 站内相对链接（README / 其他文档）在桌面内不跳转，按引用样式展示
          out.push(<span key={k} className="gd-link-ref" title={url}>{label}</span>)
        }
      }
    }
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** 表格行按未转义的 | 切分（支持 \| 转义） */
function splitRow(line: string): string[] {
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\' && line[i + 1] === '|') { cur += '|'; i++; continue }
    if (ch === '|') { cells.push(cur); cur = ''; continue }
    cur += ch
  }
  cells.push(cur)
  if (cells.length && !cells[0].trim()) cells.shift()
  if (cells.length && !cells[cells.length - 1].trim()) cells.pop()
  return cells.map(c => c.trim())
}

const isTableSep = (line: string) => /^\|?\s*:?-{2,}[^|]*(\|[^|]*)*\|?\s*$/.test(line) && line.includes('|')

export function Markdown({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let k = 0

  while (i < lines.length) {
    const line = lines[i]
    const key = `b${k++}`

    if (!line.trim()) { i++; continue }

    /* 代码块 */
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim()
      const buf: string[] = []
      i++
      while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++ }
      i++
      blocks.push(
        <pre className="gd-pre" key={key} data-lang={lang || undefined}>
          <code>{buf.join('\n')}</code>
        </pre>,
      )
      continue
    }

    /* 分隔线 */
    if (/^\s*---+\s*$/.test(line)) { blocks.push(<hr key={key} />); i++; continue }

    /* 标题 */
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) {
      const level = h[1].length
      const content = renderInline(h[2], key)
      blocks.push(level === 1 ? <h1 key={key}>{content}</h1>
        : level === 2 ? <h2 key={key}>{content}</h2>
          : level === 3 ? <h3 key={key}>{content}</h3>
            : <h4 key={key}>{content}</h4>)
      i++
      continue
    }

    /* 引用块 */
    if (/^>\s?/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++ }
      blocks.push(
        <blockquote key={key} className="gd-quote">
          {buf.map((t, idx) => t.trim()
            ? <p key={idx}>{renderInline(t, `${key}-q${idx}`)}</p>
            : null)}
        </blockquote>,
      )
      continue
    }

    /* 表格 */
    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(splitRow(lines[i])); i++ }
      blocks.push(
        <div className="gd-table-wrap" key={key}>
          <table className="gd-table">
            <thead><tr>{head.map((c, ci) => <th key={ci}>{renderInline(c, `${key}-h${ci}`)}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{r.map((c, ci) => <td key={ci}>{renderInline(c, `${key}-r${ri}c${ci}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    /* 列表（无序 / 有序） */
    const li = /^\s*([-*]|\d+[.)])\s+(.*)$/.exec(line)
    if (li) {
      const ordered = /^\d/.test(li[1])
      const items: string[] = []
      while (i < lines.length) {
        const m2 = /^\s*([-*]|\d+[.)])\s+(.*)$/.exec(lines[i])
        if (!m2) break
        items.push(m2[2])
        i++
      }
      const lis = items.map((t, idx) => <li key={idx}>{renderInline(t, `${key}-l${idx}`)}</li>)
      blocks.push(ordered ? <ol key={key}>{lis}</ol> : <ul key={key}>{lis}</ul>)
      continue
    }

    /* 段落：吃到空行或下一个块起始 */
    const para: string[] = []
    while (i < lines.length && lines[i].trim()
      && !/^(#{1,4}\s|>\s?|```|\s*---+\s*$)/.test(lines[i])
      && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])
      && !lines[i].trim().startsWith('|')) {
      para.push(lines[i].trim())
      i++
    }
    if (para.length) {
      blocks.push(<p key={key}>{renderInline(para.join(' '), key)}</p>)
    } else {
      // 防御：避免死循环
      blocks.push(<p key={key}>{renderInline(line, key)}</p>)
      i++
    }
  }

  return <div className="gd-doc"><Fragment>{blocks}</Fragment></div>
}
