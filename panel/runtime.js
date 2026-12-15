// Host React bridge. The panel never bundles its own React copy.
let runtime = null

export function setRuntime(next) {
  runtime = next
}

export function rt() {
  if (!runtime) throw new Error('[kamente] panel runtime is not ready')
  return runtime
}

export function h(type, props, ...children) {
  const React = rt().React
  return children.length ? React.createElement(type, props, ...children) : React.createElement(type, props)
}

export function frag(children) {
  const React = rt().React
  return React.createElement(React.Fragment, null, ...(Array.isArray(children) ? children : [children]))
}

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

export function api() {
  return rt().api
}

export function panelTheme() {
  if (typeof document === 'undefined') return 'dark'
  return document.querySelector('.kc-root[data-theme]')?.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
}

export function portal(node, into) {
  const ReactDOM = rt().ReactDOM
  if (!ReactDOM?.createPortal || !into) return node
  return ReactDOM.createPortal(node, into)
}

/** Portalled surfaces keep the panel's theme tokens without inheriting a clipped pane. */
export function layer(node) {
  if (typeof document === 'undefined' || !document.body) return node
  return portal(
    h('div', { className: 'kc-root k-layer', 'data-theme': panelTheme() }, node),
    document.body,
  )
}
