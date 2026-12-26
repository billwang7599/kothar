// The cases both checks for keys must pass: the core's (carryover.ts looksSecret, for what an old agent knew) and the
// Memory extension's (extensions/memory/secrets.ts looksSecret and redact, for Learned), which can't import the core's.
// Test data only, every key made up. Add a shape here when either copy learns one.

// In two parts: GitHub refuses a push with anything shaped like a GitLab token, made up or not.
const GITLAB = ['glpat', 'abcdEFGH1234ijklMNOP'].join('-')

/** A line with a key in it, and the part that must not be kept or sent. */
export const SECRET_CASES: [line: string, secret: string][] = [
  ['My OpenAI key is sk-proj-abcdefghijklmnopqrstuvwx', 'sk-proj-abcdefghijklmnopqrstuvwx'],
  ['Push with ghp_abcdefghijklmnopqrstuvwxyz0123', 'ghp_abcdefghijklmnopqrstuvwxyz0123'],
  ['Push with github_pat_11ABCDEFG0abcdefghijkl', 'github_pat_11ABCDEFG0abcdefghijkl'],
  ['Slack is xoxb-1234567890-abcdef', 'xoxb-1234567890-abcdef'],
  ['AWS is AKIAABCDEFGHIJKLMNOP', 'AKIAABCDEFGHIJKLMNOP'],
  ['Maps uses AIzaSyA1234567890abcdefghijklmnopqrstu', 'AIzaSyA1234567890abcdefghijklmnopqrstu'],
  [`GitLab is ${GITLAB}`, GITLAB],
  ['Publish with npm_abcdefghijklmnopqrstuvwxyzabcdefghij', 'npm_abcdefghijklmnopqrstuvwxyzabcdefghij'],
  ['-----BEGIN RSA PRIVATE KEY----- MIIEpAIBAAKCAQEA', 'MIIEpAIBAAKCAQEA'],
  ['The session is eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl', 'eyJzdWIiOiIxMjM0In0'],
  ['The session is eyJhbGciOiJ.eyJzdWIiOiI.c2ln', 'eyJzdWIiOiI'],
  ['Send Authorization: Bearer abcdef1234567890', 'abcdef1234567890'],
  ['Send authorization: bearer 3f2a9c41-77de-4b1c-9a52', '3f2a9c41-77de-4b1c-9a52'],
  // Named as a token too: the value goes, not only the word Bearer after the name.
  ['Use token: Bearer abcdef1234567890', 'abcdef1234567890'],
  ['password: hunter2hunter2', 'hunter2hunter2'],
  ['The api key = abcdef123', 'abcdef123'],
  // As JSON writes it, with the name in quotes.
  ['Log in with {"user": "me", "password": "hunter22"}', 'hunter22'],
]

/** Ordinary sentences neither check may take for a key: a match would lose something the user said. */
export const NOT_SECRET_CASES: string[] = [
  'Use the token from the keychain',
  'Never commit a password, token or API key',
  'Send the token as a Bearer header, never in the URL',
  'The API uses Bearer tokens',
  'Put Authorization: Bearer ${API_TOKEN} in the example, never a real one',
  'Always write Bearer <token> in the docs',
  'Run npm_config_registry against the local mirror',
  'Tokens starting with glpat- belong to GitLab, npm_ to npm and sk- to OpenAI',
  'Name branches feature/short-description-of-the-change',
  'Keep the design tokens: small, few and named by use',
]
