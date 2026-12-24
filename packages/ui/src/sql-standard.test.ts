import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { standardSQL as upstream } from '@codemirror/legacy-modes/mode/sql'
import { standardSQL } from './sql-standard.js'
import { streamHighlighter } from './highlight-stream.ts'

// A real-world sample touching every branch standardSQL turns on: keywords, types, atoms, numbers (hex, binary,
// float), strings with escapes, double-quoted identifiers, ODBC dates and .table names, placeholders, comments
// (line, block, nested), operators, brackets and punctuation, over several lines.
const SAMPLE = `-- monthly totals
/* report /* nested */ still comment */
CREATE TABLE "order items" (id INTEGER PRIMARY KEY, price DECIMAL(10, 2), note VARCHAR(255), at TIMESTAMP);
INSERT INTO orders (id, total, paid, flags) VALUES (1, 12.50, TRUE, 0x1F), (2, .5e3, NULL, b'101');
SELECT o.id, COUNT(*) AS n, SUM(i.price) / 2.0 AS half, 'it''s \\'ok\\''
FROM orders o
LEFT JOIN "order items" i ON i.order_id = o.id AND i.note LIKE '%gift%'
WHERE o.placed >= DATE '2024-01-01' AND o.at < {ts '2024-02-01 00:00:00'} AND o.flag <> ?
GROUP BY o.id HAVING n > 1 ORDER BY n DESC LIMIT 10;
SELECT .orders FROM t WHERE x IS NOT UNKNOWN;
BEGIN; UPDATE t SET v = v + 1 WHERE k IN (1, 2, 3); DELETE FROM t WHERE false;
`

const runs = (mode: Parameters<typeof streamHighlighter>[0]) => {
  const out: [number, number, string][] = []
  streamHighlighter(mode)(SAMPLE, (from, to, className) => out.push([from, to, className]))
  return out
}

test("the copied standard SQL mode colours a real sample exactly as the package's does", () => {
  const ours = runs(standardSQL)
  expect(ours.length).toBeGreaterThan(80)
  expect(ours).toEqual(runs(upstream))
  const kinds = new Set(ours.map(([, , className]) => className))
  for (const kind of ['tok-keyword', 'tok-typeName', 'tok-atom', 'tok-number', 'tok-string', 'tok-comment', 'tok-operator'])
    expect(kinds).toContain(kind)
})

test("the late highlighter file doesn't load the package's SQL file, which builds eleven dialects Kothar never uses", () => {
  const source = readFileSync(new URL('./highlight-more.ts', import.meta.url), 'utf8')
  expect(source).not.toContain('@codemirror/legacy-modes/mode/sql')
  expect(source).toContain("from './sql-standard.js'")
})
