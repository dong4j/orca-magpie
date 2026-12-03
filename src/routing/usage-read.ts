/** Give the latest explicit selection or refresh sole ownership of the Usage display. */
export function latestUsageRead<T>(read: (signal: AbortSignal) => Promise<T>, lifetime: AbortSignal) {
  let active: AbortController | undefined
  return async (quiet: boolean, accept: (answer: T) => void, fail: (error: unknown) => void) => {
    if (lifetime.aborted || (quiet && active)) return
    active?.abort()
    const own = active = new AbortController()
    const signal = AbortSignal.any([own.signal, lifetime])
    try {
      const answer = await read(signal)
      if (!signal.aborted) accept(answer)
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      if (active === own) active = undefined
    }
  }
}
