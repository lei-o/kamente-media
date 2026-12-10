/**
 * Frame-wide overlay host for the enlarged view and for confirmations.
 *
 * Rendered inside the panel, the lightbox is only as "on top" as the panel's own
 * stacking context: the host toolbar and its menus sit in a different one, so
 * the dimmed layer never owns the clicks next to it. DSH gives plugins exactly
 * one frame-wide layer for this — `shell.overlay`, documented as "above every
 * column and outside their scroll containers" — and that is where the shipped
 * context menus and dialogs live, so the preview lives there too.
 *
 * The views keep their own `viewing` state; `PreviewPortal` publishes it to the
 * layer while it is mounted, and the layer withdraws it on unmount. The confirm
 * dialog uses the same layer for the same reason: a "彻底删除" question that the
 * host chrome can cover is a question the user cannot answer.
 */
import { h, useState, useEffect, useRef, panelTheme } from './runtime.js'
import { Lightbox } from './cards.js'
import { Sheet, Button } from './ui.js'

let current = null
const listeners = new Set()

function emit() {
  for (const listener of listeners) listener(current)
}

export function usePreview() {
  const [value, setValue] = useState(current)
  useEffect(() => {
    listeners.add(setValue)
    setValue(current)
    return () => {
      listeners.delete(setValue)
    }
  }, [])
  return value
}

/**
 * Renders nothing: it publishes `{ work, files, index }` to the overlay and
 * takes it back when the owning view closes or unmounts.
 */
export function PreviewPortal({ work, files = null, index = 0, onClose }) {
  const dismiss = useRef(onClose)
  dismiss.current = onClose
  useEffect(() => {
    current = { work, files, index, dismiss: () => dismiss.current?.() }
    emit()
    return () => {
      current = null
      emit()
    }
  }, [work, files, index])
  return null
}

// ---------------------------------------------------------------- 确认弹窗
//
// Only one question at a time: the answer decides a destructive action, so a
// queue of them would be worse than refusing the second one.

let ask = null
const askListeners = new Set()

function emitAsk() {
  for (const listener of askListeners) listener(ask)
}

export function useAsk() {
  const [value, setValue] = useState(ask)
  useEffect(() => {
    askListeners.add(setValue)
    setValue(ask)
    return () => {
      askListeners.delete(setValue)
    }
  }, [])
  return value
}

/**
 * Ask a yes/no question in the frame-wide layer. Resolves `true` on confirm,
 * `false` on cancel, Esc or a click beside the sheet.
 *
 * It is data, not children: the caller lives in the panel's React tree and the
 * sheet lives in the host's, so passing a spec across keeps the two trees from
 * having to share state.
 */
export function confirmAction(spec) {
  if (askListeners.size === 0) {
    // No layer, nowhere to draw it. Refuse instead of pretending to have asked.
    console.warn('[kamente] the frame-wide layer is not mounted; the confirmation was not shown')
    return Promise.resolve(false)
  }
  if (ask) return Promise.resolve(false)
  return new Promise((resolve) => {
    ask = {
      title: spec?.title ?? '确认',
      message: spec?.message ?? '',
      confirmLabel: spec?.confirmLabel ?? '确定',
      cancelLabel: spec?.cancelLabel ?? '取消',
      danger: Boolean(spec?.danger),
      settle: (value) => {
        if (!ask) return
        ask = null
        emitAsk()
        resolve(value)
      },
    }
    emitAsk()
  })
}

function ConfirmSheet({ spec }) {
  return h(
    Sheet,
    {
      title: spec.title,
      className: 'k-sheet-narrow',
      bodyClass: 'k-confirm-b',
      onClose: () => spec.settle?.(false),
      footer: [
        h(Button, { key: 'no', onClick: () => spec.settle?.(false) }, spec.cancelLabel),
        h(
          Button,
          {
            key: 'yes',
            variant: spec.danger ? 'danger' : 'primary',
            onClick: () => spec.settle?.(true),
          },
          spec.confirmLabel,
        ),
      ],
    },
    h('p', { class: 'k-confirm' }, spec.message),
  )
}

/**
 * The layer itself. In DSH this is what `shell.overlay` renders; the browser
 * harness mounts it beside the panel, which is the same relationship.
 */
export function PreviewLayer({ theme }) {
  const preview = usePreview()
  const question = useAsk()
  if (!preview && !question) return null
  return h(
    'div',
    { className: 'kc-root k-layer', 'data-theme': theme ?? panelTheme() },
    preview
      ? h(Lightbox, {
          work: preview.work,
          files: preview.files,
          index: preview.index,
          onClose: () => preview.dismiss?.(),
        })
      : null,
    question ? h(ConfirmSheet, { spec: question }) : null,
  )
}
