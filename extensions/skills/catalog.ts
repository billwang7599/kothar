import { readFileSync } from 'node:fs'
import type { ExtensionMarketListing } from '@kothar/extension-api'

/** A skill the Skills tab offers: a Marketplace listing, plus for a bundled one the commit it's pinned to, its licence and when it was checked. */
export type CatalogSkill = ExtensionMarketListing & { ref?: string; licence?: string; checked?: string }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const REF = /^[A-Za-z0-9_.-]+$/
const PATH = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/

/** An entry of catalog.json, checked; one that names no valid skill id, repo, ref or path is dropped. */
export function checkedSkill(value: unknown): CatalogSkill | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const name = text(value.name)
  const repo = text(value.repo)
  const ref = text(value.ref)
  const path = text(value.path)
  if (!id || !SKILL_ID.test(id) || !name || !repo || !REPO.test(repo)) return undefined
  if ((ref && !REF.test(ref)) || (path && (!PATH.test(path) || path.split('/').includes('..')))) return undefined
  return {
    id,
    name,
    author: text(value.author) ?? 'Unknown',
    description: text(value.description) ?? '',
    repo,
    ...(path && { path }),
    ...(ref && { ref }),
    ...(text(value.licence) && { licence: text(value.licence) }),
    ...(text(value.checked) && { checked: text(value.checked) }),
  }
}

export function parseSkillCatalog(json: string): CatalogSkill[] {
  try {
    const parsed: unknown = JSON.parse(json)
    const list = isRecord(parsed) && Array.isArray(parsed.skills) ? parsed.skills : []
    const seen = new Set<string>()
    return list.flatMap((value) => {
      const skill = checkedSkill(value)
      if (!skill || seen.has(skill.id)) return []
      seen.add(skill.id)
      return [skill]
    })
  } catch {
    return []
  }
}

/** The skills Kothar ships a pointer to, checked by hand: never their text, only where to read it. */
export const BUNDLED_SKILLS = parseSkillCatalog(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'))

/** The bundled skills with the Marketplace's own listings; a Marketplace listing with a bundled skill's id replaces it. */
export function mergedSkills(listed: ExtensionMarketListing[], bundled: CatalogSkill[] = BUNDLED_SKILLS): CatalogSkill[] {
  const byId = new Map<string, CatalogSkill>(bundled.map((skill) => [skill.id, skill]))
  for (const listing of listed) byId.set(listing.id, listing)
  return [...byId.values()]
}
