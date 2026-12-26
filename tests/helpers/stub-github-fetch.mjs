/**
 * Preloaded (`node --import`) into check-model-sync.ts by its test: replaces `fetch` with
 * scripted GitHub answers, so the real script runs without the network (ADEV-1274).
 *
 * STUB_TREE and STUB_SWIFT are comma-separated answers for the file list and for Task.swift:
 * an HTTP status, `network` (fetch rejects) or `cut` (a 200 whose body breaks off). The last
 * one repeats. Each request prints `[stub] <tree|swift> <answer>`.
 */
const script = {
  tree: (process.env.STUB_TREE ?? '200').split(','),
  swift: (process.env.STUB_SWIFT ?? '200').split(','),
}

const BODY = {
  tree: JSON.stringify({ tree: [{ type: 'blob', path: 'Astrid App/Models/Task.swift' }] }),
  swift: 'struct Task: Codable {\n    var id: String\n    var title: String\n}\n',
}

// The backoff between tries is not what these tests measure, so do not wait for it.
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args)

globalThis.fetch = async (url) => {
  const kind = String(url).includes('/git/trees/') ? 'tree' : 'swift'
  const answer = script[kind].length > 1 ? script[kind].shift() : script[kind][0]
  console.log(`[stub] ${kind} ${answer}`)
  if (answer === 'network') throw new TypeError('fetch failed')
  if (answer === 'cut') {
    return new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }))
  }
  return new Response(answer === '200' ? BODY[kind] : 'error', { status: Number(answer) })
}
