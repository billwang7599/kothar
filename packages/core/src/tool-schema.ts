// Compiles the JSON Schema an extension's or MCP server's tool declares for its input (kothar-mcp.ts).
import { fromJsonSchema } from '@modelcontextprotocol/server'
import { addFormats, Ajv, AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv'
import { isRecord } from './util.ts'

type Validator = NonNullable<Parameters<typeof fromJsonSchema>[1]>
type Schema = Parameters<Validator['getValidator']>[0]

// Keywords holding schemas by a name the tool's author picked, so a "format" in there is a name, not the keyword.
const NAMED_SCHEMAS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'])
// Keywords holding plain values, which a schema's rules never reach into.
const VALUES = new Set(['const', 'enum', 'default', 'examples'])

// Made on first use, so starting Kothar doesn't wait for it.
let formats: InstanceType<typeof Ajv>['formats'] | undefined
function knownFormat(name: string) {
  if (!formats) {
    const ajv = new Ajv({ strict: false })
    addFormats(ajv)
    formats = ajv.formats
  }
  return Object.hasOwn(formats, name)
}

// JSON Schema says to ignore a format you don't know (Rust servers write "uint32" and the like). Ajv does, but prints
// a warning for each one every time a session starts, so it gets the schema without them.
export function withoutUnknownFormats(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutUnknownFormats)
  if (!isRecord(schema)) return schema
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key, value]) => key !== 'format' || typeof value !== 'string' || knownFormat(value))
      .map(([key, value]) => {
        if (VALUES.has(key)) return [key, value]
        if (NAMED_SCHEMAS.has(key) && isRecord(value)) {
          return [key, Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, withoutUnknownFormats(inner)]))]
        }
        return [key, withoutUnknownFormats(value)]
      }),
  )
}

const base = new AjvJsonSchemaValidator()
// Ajv keeps every schema object it has compiled, so one schema is only ever copied once.
const copies = new WeakMap<object, Schema>()
const validator: Validator = {
  getValidator(schema) {
    const copy = copies.get(schema) ?? (withoutUnknownFormats(schema) as Schema)
    copies.set(schema, copy)
    return base.getValidator(copy)
  },
}

// Agents still see the schema as the tool declares it; only the check on a call's input uses the copy.
export const toolInputSchema = (schema: unknown) => fromJsonSchema<Record<string, unknown>>(schema as Schema, validator)
