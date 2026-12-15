/**
 * 插件节点参数表单（schema 驱动，纯受控组件）。
 *
 * 支持 params.properties 中仅有的 string / integer / number / boolean 四种类型
 * （与 sidecar 校验器 ALLOWED_PARAM_TYPES 对齐），string 带 enum 渲染为下拉。
 * 无 properties 时渲染为空（返回 null）。
 */
import type { PluginNodeDef } from './registry'

export interface ParamSchema {
  type?: 'string' | 'integer' | 'number' | 'boolean'
  title?: string
  description?: string
  default?: unknown
  enum?: unknown[]
  minimum?: number
  maximum?: number
  maxLength?: number
}

function Field({ k, sch, value, onChange }: {
  k: string; sch: ParamSchema; value: unknown; onChange: (k: string, v: unknown) => void
}) {
  const label = sch.title || k
  const desc = sch.description

  if (sch.type === 'boolean') {
    return (
      <label className="label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input type="checkbox" checked={!!value} onChange={e => onChange(k, e.target.checked)} />
        <span>{label}</span>
        {desc && <span className="muted small">{desc}</span>}
      </label>
    )
  }

  if (sch.type === 'integer' || sch.type === 'number') {
    return (
      <div>
        <label className="label">{label}{desc && <span className="muted small"> · {desc}</span>}</label>
        <input
          className="input" type="number"
          min={sch.minimum} max={sch.maximum}
          value={value === undefined || value === null || value === '' ? '' : String(value)}
          onChange={e => {
            const raw = e.target.value
            if (raw === '') { onChange(k, ''); return }
            const n = sch.type === 'integer' ? parseInt(raw, 10) : parseFloat(raw)
            onChange(k, Number.isFinite(n) ? n : raw)
          }}
        />
      </div>
    )
  }

  // string（含 enum → 下拉）
  if (Array.isArray(sch.enum) && sch.enum.length) {
    return (
      <div>
        <label className="label">{label}</label>
        <select className="select" value={String(value ?? '')} onChange={e => onChange(k, e.target.value)}>
          {sch.enum.map(o => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
        </select>
      </div>
    )
  }

  return (
    <div>
      <label className="label">{label}</label>
      <input className="input" value={String(value ?? '')} maxLength={sch.maxLength}
        onChange={e => onChange(k, e.target.value)} />
    </div>
  )
}

export default function PluginParams({ nodeDef, value, onChange }: {
  nodeDef: PluginNodeDef
  value: Record<string, unknown>
  onChange: (patch: Record<string, unknown>) => void
}) {
  const props = nodeDef?.params?.properties
  if (!props || !Object.keys(props).length) return null

  return (
    <div className="cx-params">
      <div className="cx-params-title">参数</div>
      {Object.entries(props).map(([k, sch]) => (
        <Field key={k} k={k} sch={sch as ParamSchema} value={value?.[k]}
          onChange={(kk, v) => onChange({ [kk]: v })} />
      ))}
    </div>
  )
}
