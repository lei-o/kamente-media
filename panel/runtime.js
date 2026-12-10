/**
 * Panel runtime bridge.
 *
 * The React build of the workspace runs inside the DSH page and must use the
 * host's single React instance (no second copy, per the plugin rules). The
 * client half calls `setRuntime({ React, ReactDOM, api })` before rendering;
 * every module below reads React through these wrappers so no file has to
 * import or bundle React itself.
 */

let runtime = null

export function setRuntime(next) {
  runtime = next
}

export function rt() {
  if (!runtime) throw new Error('[kamente] panel runtime has not been initialised')
  return runtime
}

export function h(type, props, ...children) {
  const { React } = rt()
  if (children.length === 0) return React.createElement(type, props)
  return React.createElement(type, props, ...children)
}

export function frag(children) {
  const { React } = rt()
  const list = Array.isArray(children) ? children : [children]
  return React.createElement(React.Fragment, null, ...list)
}

// Hook wrappers: React tracks hooks by call order inside a render, so these
// forward one-to-one and behave exactly like the originals.
export function useState(initial) {
  return rt().React.useState(initial)
}
export function useEffect(effect, deps) {
  return rt().React.useEffect(effect, deps)
}
export function useRef(initial) {
  return rt().React.useRef(initial)
}
export function useCallback(fn, deps) {
  return rt().React.useCallback(fn, deps)
}

/** The API client handed in by the host half. */
export function api() {
  return rt().api
}

/**
 * The theme the panel is currently painting with.
 *
 * The panel root carries `data-theme`; reading it live is what lets a layer that
 * lives outside that root (see `layer`) keep the same tokens, including after
 * the host flips light/dark and re-renders us.
 */
export function panelTheme() {
  if (typeof document === 'undefined') return 'dark'
  const value = document.querySelector('.kc-root[data-theme]')?.getAttribute('data-theme')
  return value === 'light' ? 'light' : 'dark'
}

/**
 * Render a node somewhere else in the document (host `react-dom`).
 *
 * Falls back to rendering in place when the host did not hand us a renderer, so
 * a missing ReactDOM degrades to the old behaviour instead of a blank panel.
 */
export function portal(node, into) {
  const { ReactDOM } = rt()
  if (!ReactDOM?.createPortal || !into) return node
  return ReactDOM.createPortal(node, into)
}

/**
 * One floating layer: the preview and every sheet.
 *
 * `position: fixed` is only fixed relative to the *viewport* when no ancestor
 * clips or transforms it — inside the chat pane DSH is free to do both, which
 * would leave the dimmed area covering the pane instead of the window (and the
 * host toolbar still clickable next to it). Portalling to `<body>` takes that
 * away from the host layout entirely; `.kc-root` on the wrapper keeps the panel
 * tokens available to the portalled subtree, and `display: contents` (see
 * extra.css) makes sure the wrapper itself never paints or blocks anything.
 */
export function layer(node) {
  if (typeof document === 'undefined' || !document.body) return node
  return portal(h('div', { className: 'kc-root k-layer', 'data-theme': panelTheme() }, node), document.body)
}
