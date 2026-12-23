# Releasing

Pushing a `v*` tag runs `.github/workflows/release.yml` on a macOS runner: it builds, signs, notarizes and staples
the app and DMG (`packages/desktop/scripts/signing.ts`), checks them with `spctl`, and publishes a GitHub Release with
`Kothar-<version>-arm64.dmg` (the website's Download link, `kothar.sh/download`, redirects to the newest) and the
update files: `Kothar-<version>-arm64-mac.zip`, its `.blockmap` and `latest-mac.yml`. Installed copies read
`latest-mac.yml` from the newest release, so a release without it (or with a wrong hash) updates no one;
`packages/desktop/scripts/release-files.ts` checks it before anything is published. A tag with a hyphen makes a
pre-release, which installed copies skip. **Actions → Release → Run workflow** is a dry run that publishes nothing.

## Secrets (one time)

Under the repo's Settings → Secrets and variables → Actions. The job names any that are missing. The repo has them all (the
certificate, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`), and a dry run on `main` passed, so a pushed
tag does the whole release.

| Secret | What it is |
|---|---|
| `MACOS_CERTIFICATE_P12` | Developer ID Application certificate and key, base64 `.p12` |
| `MACOS_CERTIFICATE_PASSWORD` | the `.p12`'s export password |
| `APPLE_API_KEY_P8` | App Store Connect API key (Developer role), base64 `.p8` |
| `APPLE_API_KEY_ID` | that key's ID |
| `APPLE_API_ISSUER` | the Issuer ID above the keys list |

Or, instead of the API key, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` (`338W2JWGTX`). Export
the `.p12` from Keychain Access (My Certificates → the Developer ID certificate with its key → Export), download the
`.p8` from App Store Connect → Users and Access → Integrations (only once), and encode each with
`base64 -i <file> | pbcopy`. Delete the local copies afterwards.

## Cutting a release

1. Bump `version` in `packages/desktop/package.json` in a PR and merge it. The tag must match it.
2. `git switch main && git pull && git tag v0.2.0 && git push origin v0.2.0`
3. Watch Actions → Release. If it fails, fix `main` and move the tag (`git tag -f`, `git push -f origin v0.2.0`) or
   bump the version.

## Releasing from your Mac (fallback)

If the workflow can't run (expired secrets, Actions down), the same release can be built locally, with the Developer ID
certificate and the `kothar-notary` profile on your Mac ([packages/desktop/README.md](../packages/desktop/README.md)):

1. Steps 1 and 2 above (bump, merge, push the tag). If the tag's workflow run fails, that's fine.
2. `npm ci && npm run package`. Its first line must say it's signed and notarized.
3. `cd packages/desktop && node scripts/release-files.ts upload v0.2.0`. It checks `latest-mac.yml` against the zip,
   then creates the release with every file (or adds them to an existing one).
