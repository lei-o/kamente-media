/**
 * Asset picker: choose one of the produced works (or a local file) for a
 * reference image, a first/last frame, or a 编排 clip.
 *
 * A local file is inlined as a data URL, so it travels inside a JSON request
 * body: `LOCAL_LIMIT_MB` keeps one careless 40 MB photo from turning into a
 * 53 MB upload that the gateway would reject anyway.
 */
import { h, useState } from './runtime.js'
import { Modal, Button, Empty } from './ui.js'
import { Thumb } from './cards.js'
import { badgeText, dayText } from './data.js'

const LOCAL_LIMIT_MB = 10
const LOCAL_LIMIT_BYTES = LOCAL_LIMIT_MB * 1024 * 1024

export function AssetPicker({ title, works, onPick, onClose, allowLocal = false }) {
  const [busy, setBusy] = useState(false)
  const [warn, setWarn] = useState('')

  const readLocal = (file) => {
    if (!file) return
    if (file.size > LOCAL_LIMIT_BYTES) {
      const mb = (file.size / 1024 / 1024).toFixed(1)
      setWarn(`${file.name} 是 ${mb} MB，超过 ${LOCAL_LIMIT_MB} MB 上限；请先压缩或裁切后再选`)
      return
    }
    setWarn('')
    setBusy(true)
    const reader = new FileReader()
    reader.onload = () => {
      setBusy(false)
      onPick({ local: true, dataUrl: String(reader.result), name: file.name })
    }
    reader.onerror = () => {
      setBusy(false)
      setWarn(`读取 ${file.name} 失败，换一张试试`)
    }
    reader.readAsDataURL(file)
  }

  return h(
    Modal,
    {
      title,
      onClose,
      footer: [
        allowLocal
          ? h(
              'label',
              { key: 'local', class: 'btn next', style: { cursor: 'pointer' } },
              busy ? '读取中…' : `本机文件（≤${LOCAL_LIMIT_MB} MB）`,
              h('input', {
                type: 'file',
                accept: 'image/*',
                style: { display: 'none' },
                onChange: (event) => {
                  const file = event.target.files?.[0]
                  // Re-picking the same file must fire again.
                  event.target.value = ''
                  readLocal(file)
                },
              }),
            )
          : null,
        h(Button, { key: 'close', onClick: onClose }, '取消'),
      ],
    },
    warn ? h('div', { class: 'hint', style: { color: 'var(--danger, #cf222e)', gridColumn: '1 / -1' } }, warn) : null,
    works.length
      ? works.map((work) =>
          h(
            'button',
            {
              key: work.id,
              class: 'k-pick',
              type: 'button',
              onClick: () => onPick({ work }),
            },
            h(Thumb, { work, className: 'th' }),
            h('div', { class: 'nm' }, work.prompt || '（无提示词）'),
            h('div', { class: 'dd' }, `${badgeText(work)} · ${dayText(work.createdAt)}`),
          ),
        )
      : h('div', { style: { gridColumn: '1 / -1' } }, h(Empty, { icon: 'empty', title: '没有可选的素材', hint: '先在工作台生成一个' })),
  )
}
