/**
 * Forwarding one panel request to the local service.
 *
 * There is one failure that is not the user's fault and cannot be answered
 * honestly: a settings save re-instantiates the plugin, so the service stops and
 * a fresh one starts — with a new write token and, if the port was taken at that
 * instant, a new port. A handler that was already running still remembers the
 * old pair and would answer `401 缺少或错误的 X-Kamente-Token` (or ECONNREFUSED)
 * for a request that is perfectly valid.
 *
 * Both answers are safe to retry, which is why this heals instead of guessing:
 *
 * - `401` means the service rejected the request before doing anything.
 * - `ECONNREFUSED` means nothing was listening, so nothing ran.
 *
 * Anything else — a timeout, a 500, a half-delivered POST — is returned as is:
 * retrying a generation that may already be running would duplicate work.
 */
export function isConnectionRefused(error) {
  const codes = [error?.code, error?.cause?.code, error?.errno]
  return codes.includes('ECONNREFUSED')
}

/**
 * `resolve()` answers `{ baseUrl, token }`; `reset()` drops the cached one;
 * `send(target)` performs the actual request and resolves to a `Response`.
 */
export async function forwardWithHeal({ resolve, reset, send }) {
  const first = await resolve()
  let res
  try {
    res = await send(first)
  } catch (error) {
    if (!isConnectionRefused(error)) throw error
    reset()
    return send(await resolve())
  }
  if (res.status !== 401) return res
  // The token was rejected: the body is a small JSON error we will not use, and
  // dropping it keeps undici from warning about an unconsumed response.
  await res.body?.cancel?.().catch(() => {})
  reset()
  return send(await resolve())
}
