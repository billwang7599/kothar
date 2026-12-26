// Text that looks like a credential. Learned never keeps one, and the background pass never sends one to the model.
// The core has a check of its own (carryover.ts), which an extension can't import: both pass the same cases
// (packages/core/src/secret-cases.ts). A match loses what the user said, so ordinary words must never be one.
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{10,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g,
  // A Bearer value: with a digit, so "bearer authentication/authorization" stays. Before the names below, which would
  // take "token: Bearer" and leave the value.
  /\bBearer\s+(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key)\s*(?:is\s*)?[:=]\s*\S{4,}/gi,
  // The same as JSON writes it, the name in quotes; a type there ({"token": string}) is no secret.
  /\b(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key)["']\s*[:=]\s*["']?(?!(?:string|number|boolean|undefined)\b)[^\s"'<>]{6,}/gi,
  // A long run of mixed letters and digits, as random keys are.
  /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}\b/g,
]
export const looksSecret = (text: string) => SECRET_PATTERNS.some((pattern) => new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text))
export const redact = (text: string) => SECRET_PATTERNS.reduce((out, pattern) => out.replace(pattern, '[secret]'), text)
