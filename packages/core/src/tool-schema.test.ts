import { afterEach, describe, expect, it, vi } from 'vitest'
import { toolInputSchema, withoutUnknownFormats } from './tool-schema.ts'

const issuesOf = async (schema: ReturnType<typeof toolInputSchema>, input: unknown) => (await schema['~standard'].validate(input)).issues

describe('toolInputSchema', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each(['https://json-schema.org/draft/2020-12/schema', 'http://json-schema.org/draft-07/schema#'])(
    "prints nothing about a format it doesn't know, and still checks the rest (%s)",
    async ($schema) => {
      const printed = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
      const declared = {
        $schema,
        type: 'object',
        properties: { max_side: { type: 'integer', format: 'uint32', minimum: 0 }, bin: { type: ['integer', 'null'], format: 'uint64' } },
        required: ['max_side'],
      }
      const schema = toolInputSchema(declared)
      expect(await issuesOf(schema, { max_side: 5, bin: null })).toBeUndefined()
      expect(await issuesOf(schema, { max_side: -1 })).toHaveLength(1)
      expect(await issuesOf(schema, {})).toHaveLength(1)
      for (const spy of printed) expect(spy).not.toHaveBeenCalled()
      // What agents are shown keeps the format.
      expect(schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })).toBe(declared)
    },
  )

  it('still checks the formats it knows', async () => {
    const schema = toolInputSchema({ type: 'object', properties: { to: { type: 'string', format: 'email' } } })
    expect(await issuesOf(schema, { to: 'a@example.com' })).toBeUndefined()
    expect(await issuesOf(schema, { to: 'nobody' })).toHaveLength(1)
  })
})

describe('withoutUnknownFormats', () => {
  it('drops them at any depth', () => {
    expect(
      withoutUnknownFormats({ $defs: { n: { format: 'uint8' } }, anyOf: [{ items: { format: 'uint', type: 'integer' } }, { format: 'date' }] }),
    ).toEqual({ $defs: { n: {} }, anyOf: [{ items: { type: 'integer' } }, { format: 'date' }] })
  })

  it('leaves alone a property named format, and plain values that have one', () => {
    const schema = {
      properties: { format: { type: 'string', enum: ['png'] }, default: { const: { format: 'uint32' } } },
      default: { format: 'png' },
      required: ['format'],
    }
    expect(withoutUnknownFormats(schema)).toEqual(schema)
  })
})
