// Only deliberate searches arm the timer. Background refreshes, pagination
// and returning to an old query after clearing history must not refill it.
export function resultHistory(api, onError, delay = 600) {
  let pending, timer, requested = false, generation = 0
  function clearPending() {
    // A write already dispatched to the bridge can still reject later.
    generation++
    clearTimeout(timer)
    timer = null
    pending = null
  }
  function cancel() {
    clearPending()
    requested = false
  }
  function flush() {
    const path = pending
    requested = false
    // An empty flush after the timer fired does not cancel that write.
    if (!path) return
    clearPending()
    const write = generation
    return api.recordSearchResult(path).catch(error => {
      if (write === generation) return onError(error)
    })
  }
  function select(query, file) {
    clearPending()
    if (!query.trim() || !file?.path) return
    pending = file.path
    timer = setTimeout(flush, delay)
  }
  function results(query, file) {
    const record = requested
    // A fresh result set supersedes a row selected while its request was in
    // flight. It also clears a pending row when a filter returns no results.
    cancel()
    if (record) select(query, file)
  }
  return {
    begin() { cancel(); requested = true },
    results,
    select, cancel, flush,
  }
}
