// The frame-wide overlay used by DSH's `shell.overlay` slot: previews and confirmations.
import { h, useState, useEffect, useRef, panelTheme } from './runtime.js'
import { Lightbox, Sheet, Button } from './ui.js'

const preview = { value: null, listeners: new Set() }
const ask = { value: null, listeners: new Set() }

function emit(store) {
  for (const listener of store.listeners) listener(store.value)
}

function useStore(store) {
  const [value, setValue] = useState(store.value)
  useEffect(() => {
    store.listeners.add(setValue)
    setValue(store.value)
    return () => store.listeners.delete(setValue)
  }, [])
  return value
}

export function usePreview() {
  return useStore(preview)
}

/** Publishes a preview to the overlay while mounted; the owning view keeps the state. */
export function PreviewPortal({ work, files = null, index = 0, onClose }) {
  const dismiss = useRef(onClose)
  dismiss.current = onClose
  useEffect(() => {
    preview.value = { work, files, index, dismiss: () => dismiss.current?.() }
    emit(preview)
    return () => {
      preview.value = null
      emit(preview)
    }
  }, [work, files, index])
  return null
}

export function useAsk() {
  return useStore(ask)
}

/** Ask a yes/no question in the frame-wide layer. Resolves only after a real answer. */
export function confirmAction(spec) {
  if (!ask.listeners.size) return Promise.resolve(false)
  if (ask.value) return Promise.resolve(false)
  return new Promise((resolve) => {
    const item = {
      title: spec?.title ?? '确认',
      message: spec?.message ?? '',
      confirmLabel: spec?.confirmLabel ?? '确定',
      cancelLabel: spec?.cancelLabel ?? '取消',
      danger: Boolean(spec?.danger),
      settle: (value) => {
        if (!ask.value) return
        ask.value = null
        emit(ask)
        resolve(value)
      },
    }
    ask.value = item
    emit(ask)
  })
}

function ConfirmSheet({ spec }) {
  return h(
    Sheet,
    {
      title: spec.title,
      className: 'sheet-narrow',
      onClose: () => spec.settle(false),
      footer: fragButtons(spec),
    },
    h('p', { className: 'confirm-text' }, spec.message),
  )
}

function fragButtons(spec) {
  return [
    h(Button, { key: 'no', onClick: () => spec.settle(false) }, spec.cancelLabel),
    h(Button, { key: 'yes', variant: spec.danger ? 'danger' : 'primary', onClick: () => spec.settle(true) }, spec.confirmLabel),
  ]
}

export function PreviewLayer({ theme }) {
  const current = usePreview()
  const question = useAsk()
  if (!current && !question) return null
  return h(
    'div',
    { className: 'kc-root k-layer', 'data-theme': theme ?? panelTheme() },
    current ? h(Lightbox, { work: current.work, files: current.files, index: current.index, onClose: current.dismiss }) : null,
    question ? h(ConfirmSheet, { spec: question }) : null,
  )
}
