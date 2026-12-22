/** 红绿书 · 阶段条（输入主题 → 确认大纲 → 生成图文 → 结果与发布） */

const STEPS = [
  { key: 'input', label: '输入主题' },
  { key: 'outline', label: '确认大纲' },
  { key: 'generate', label: '生成图文' },
  { key: 'result', label: '结果与发布' },
]

export default function StageBar({ active }: { active: number }) {
  return (
    <div className="rb-stagebar">
      {STEPS.map((s, i) => (
        <div key={s.key} className={`rb-step ${i === active ? 'on' : ''} ${i < active ? 'done' : ''}`}>
          <b>{i < active ? '✓' : i + 1}</b>
          <span>{s.label}</span>
        </div>
      ))}
    </div>
  )
}
