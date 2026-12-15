// Regenerate an existing image or video: review the prompt, optionally edit it, then submit.
import { h, useEffect, useRef, useState } from './runtime.js'
import { Button, Icon, Modal, Spinner } from './ui.js'
import { sizeText } from './data.js'

export function regeneratePayload(work, prompt = work?.prompt ?? '') {
  if (!work || (work.kind !== 'image' && work.kind !== 'video')) return null
  const p = work.params ?? {}
  const base = {
    kind: work.kind, model: work.model, prompt: String(prompt).trim(), count: p.count ?? 1,
    watermark: p.watermark === true, source: 'bench',
    ...(Number(p.width) > 0 && Number(p.height) > 0 ? { width: Number(p.width), height: Number(p.height) } : {}),
    ...(p.seed !== undefined && p.seed !== null && p.seed !== '' ? { seed: p.seed } : {}),
  }
  if (work.kind === 'image') return { ...base, format: p.format ?? 'png', refs: [] }
  return {
    ...base,
    ...(p.resolution ? { resolution: p.resolution } : {}),
    ...(p.ratio ? { ratio: p.ratio } : {}),
    ...(p.duration ? { duration: Number(p.duration) } : {}),
  }
}

export function regenerateSummary(work, caps = {}) {
  const p = work?.params ?? {}
  const model = caps?.models?.[work?.model] ?? caps?.[work?.model]
  const parts = [model?.label ?? work?.model ?? (work?.kind === 'video' ? '视频' : '图片')]
  if (work?.kind === 'video') {
    if (p.resolution) parts.push(p.resolution)
    if (p.ratio) parts.push(p.ratio)
    if (!p.resolution && !p.ratio && p.width && p.height) parts.push(sizeText(p.width, p.height))
    if (p.duration) parts.push(`${p.duration} 秒`)
    parts.push(`${Number(p.count) || 1} 条`)
  } else {
    if (p.width && p.height) parts.push(sizeText(p.width, p.height))
    if (p.format) parts.push(String(p.format).toUpperCase())
    parts.push(`${Number(p.count) || 1} 张`)
  }
  return parts.join(' · ')
}

export function RegenerateDialog({ work, caps, onSubmit, onClose }) {
  const [prompt, setPrompt] = useState(work?.prompt ?? '')
  const [need, setNeed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef(null)
  useEffect(() => {
    const node = input.current
    if (!node) return
    node.focus()
    node.setSelectionRange?.(node.value.length, node.value.length)
  }, [])

  const submit = async () => {
    if (busy) return
    const text = prompt.trim()
    if (!text) { setNeed(true); input.current?.focus(); return }
    setBusy(true)
    setError('')
    try {
      await onSubmit(work, text)
      onClose()
    } catch (failure) {
      setError(String(failure?.message ?? failure))
      setBusy(false)
    }
  }
  const kind = work.kind === 'video' ? '视频' : '图片'
  return h(Modal, {
    title: `重新生成${kind}`, onClose: busy ? () => {} : onClose, className: 'sheet-regenerate',
    footer: [
      h(Button, { key: 'cancel', disabled: busy, onClick: onClose }, '取消'),
      h(Button, { key: 'go', variant: 'primary', disabled: busy, onClick: submit }, busy ? [h(Spinner, { key: 'busy', label: '提交重新生成' }), '提交中…'] : '生成'),
    ],
  },
  h('div', { className: 'regen-context' },
    h('span', { className: 'regen-icon', 'aria-hidden': 'true' }, h(Icon, { name: work.kind === 'video' ? 'film' : 'image', size: 18 })),
    h('div', { className: 'regen-context-copy' }, h('span', { className: 'regen-context-label' }, '沿用原设置'), h('strong', null, regenerateSummary(work, caps)))),
  h('label', { className: 'regen-field' },
    h('span', { className: 'regen-label' }, '提示词'),
    h('textarea', {
      ref: input, className: `regen-prompt${need ? ' invalid' : ''}`, value: prompt, rows: 5,
      placeholder: '描述你想生成的画面…', 'aria-invalid': need ? 'true' : undefined,
      onChange: (event) => { setNeed(false); setError(''); setPrompt(event.target.value) },
      onKeyDown: (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit() } },
    })),
  need ? h('div', { className: 'field-error', role: 'alert' }, '先写一句画面描述。') : null,
  error ? h('div', { className: 'notice error', role: 'alert' }, error) : null,
  )
}
