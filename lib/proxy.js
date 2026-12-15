export const isConnectionRefused = (error) => [error?.code, error?.cause?.code, error?.errno].includes('ECONNREFUSED')

/** Retry once only when the request provably did nothing: 401 or refused connection. */
export async function forwardWithHeal({ resolve, reset, send }) {
  let res
  try {
    res = await send(await resolve())
  } catch (error) {
    if (!isConnectionRefused(error)) throw error
    reset()
    return send(await resolve())
  }
  if (res.status !== 401) return res
  await res.body?.cancel?.().catch(() => {})
  reset()
  return send(await resolve())
}
