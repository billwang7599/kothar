// A node:test reporter for the grader: one JSON line per top-level test, { name, status: pass | fail | skip }.
export default async function* reporter(source) {
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue
    const { name, nesting, skip, details } = event.data
    if (nesting !== 0 || details?.type === 'suite') continue
    const status = skip ? 'skip' : event.type === 'test:pass' ? 'pass' : 'fail'
    const error = status === 'fail' ? String(details?.error?.cause?.message ?? details?.error?.message ?? '').slice(0, 300) : undefined
    yield JSON.stringify({ name, status, ...(error && { error }) }) + '\n'
  }
}
