# Kothar desktop app

`npm run package` (from the repo root) builds `packages/desktop/release/Kothar-<version>-arm64.dmg` for Apple Silicon,
and the update files beside it: `Kothar-<version>-arm64-mac.zip`, its `.blockmap` and `latest-mac.yml` (see
[Updates](#updates)). It never uploads anything. The first line it prints says how the build is signed:

- `Kothar will be UNSIGNED …`: no Developer ID certificate was found. The app gets an ad-hoc signature, which runs on the
  Mac that built it; other Macs block it until it's opened with right-click → Open.
- `Kothar will be signed with "Developer ID Application: …" and notarized with the notarytool profile "kothar-notary".`:
  the release build. Any Mac opens it without a warning.

`scripts/signing.ts` makes the decision, and its header lists every variable it reads. `KOTHAR_UNSIGNED=1` forces an
unsigned build.

## Signing and notarizing: one-time setup

You need an Apple Developer Program membership that Apple has approved (developer.apple.com/account shows your
membership). Each step below is done once per Mac.

### 1. Create a Developer ID Application certificate

The easy way is **Xcode → Settings → Accounts**. Add your Apple ID, select your team, click **Manage Certificates…**,
then **+** → **Developer ID Application**. Xcode puts the certificate and its private key in your login keychain.

Without Xcode:

1. Open **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority…**. Enter your
   email and name, choose **Saved to disk**, and save `CertificateSigningRequest.certSigningRequest`.
2. At developer.apple.com/account/resources/certificates, click **+**, choose **Developer ID Application** (G2 Sub-CA),
   and upload the request.
3. Download `developerID_application.cer` and double-click it, which adds it to your login keychain.

Check it, and note the name in quotes:

```sh
security find-identity -v -p codesigning
#   1) 4F3A… "Developer ID Application: Bill Wang (AB12CD34EF)"
```

The 10 characters in brackets are your **Team ID**. developer.apple.com/account → Membership details also shows it.

Keep a backup. In Keychain Access, open **My Certificates**, right-click the certificate, choose **Export…**, and save
a `.p12` with a password somewhere safe. Apple lets you have only a few Developer ID certificates.

### 2. Make an app-specific password

At account.apple.com → **Sign-In and Security → App-Specific Passwords**, click **+** and name it `kothar-notary`. Copy
the password (`abcd-efgh-ijkl-mnop`). Apple shows it only once.

### 3. Save the notary credentials in your keychain

```sh
xcrun notarytool store-credentials kothar-notary \
  --apple-id you@example.com --team-id AB12CD34EF --password abcd-efgh-ijkl-mnop
```

notarytool checks the credentials with Apple and saves them in your keychain as the profile `kothar-notary`. The
build finds that profile by itself, so the password never goes in a file or an environment variable. To keep it out
of your shell history too, leave out `--password` and type the password when notarytool asks for it.

Current notarytool saves profiles where `security` and Keychain Access can't show them, so the build checks the profile
with `xcrun notarytool history --keychain-profile kothar-notary`, which signs in to Apple. That needs the network:
offline, the build can't see the profile and isn't notarized. A profile named with `KOTHAR_NOTARY_PROFILE` or
`APPLE_KEYCHAIN_PROFILE` that doesn't work stops the build with notarytool's error.

### 4. Build

```sh
npm run package
```

With one Developer ID certificate in the keychain and the `kothar-notary` profile saved, the build signs every binary
in Kothar.app with the hardened runtime, and the entitlements in `assets/entitlements.mac.plist`. It then sends the app
to Apple's notary service, staples the ticket onto the app, builds and signs the DMG, and notarizes and staples the DMG
too. Each notarization usually takes 1 to 10 minutes. If Apple rejects a submission, the build stops and prints Apple's
log.

macOS may ask once to let `codesign` use the private key. Choose **Always Allow**.

### 5. Verify

```sh
cd packages/desktop/release
codesign --verify --deep --strict --verbose=2 mac-arm64/Kothar.app   # valid on disk, satisfies its Designated Requirement
spctl -a -vvv -t exec mac-arm64/Kothar.app                          # accepted, source=Notarized Developer ID
spctl -a -vvv -t open --context context:primary-signature Kothar-0.1.0-arm64.dmg
xcrun stapler validate mac-arm64/Kothar.app                         # The validate action worked!
xcrun stapler validate Kothar-0.1.0-arm64.dmg
```

The real test is on another Mac. Download the DMG through a browser, so it gets the quarantine flag, open it and launch
Kothar. No warning should appear.

## Other ways to give credentials

The build checks for credentials in this order. The first match wins.

| Signing | |
|---|---|
| `CSC_NAME="Bill Wang (AB12CD34EF)"` | picks one certificate when the keychain holds several |
| `CSC_LINK=/path/cert.p12` + `CSC_KEY_PASSWORD` | a `.p12` instead of the keychain (CI) |

| Notarization | |
|---|---|
| `APPLE_KEYCHAIN_PROFILE` (+ `APPLE_KEYCHAIN`) | another notarytool profile, optionally in another keychain |
| `KOTHAR_NOTARY_PROFILE` | another profile name instead of `kothar-notary` in the login keychain |
| `APPLE_API_KEY` (path to the `.p8`) + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER` | an App Store Connect API key (the release workflow) |
| `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID` | no saved profile. The password is passed to notarytool on its command line, where other processes on the Mac can see it, so prefer the profile |
| none of these | the `kothar-notary` profile |

Credentials in the environment win over the `kothar-notary` profile, so the build doesn't sign in to Apple just to look
for a profile it won't use. If only some variables of a group are set, or `APPLE_API_KEY` names no file, the build stops
instead of shipping an app that isn't notarized. A signed build with no notarization credentials still works, and its
first line says `NOT notarized`; `KOTHAR_REQUIRE_NOTARIZED=1` makes that, or an unsigned build, stop the build instead.

## Releases from GitHub Actions

`.github/workflows/release.yml` does this same build on a Mac runner when a `v*` tag is pushed, and publishes a GitHub
Release with the DMG and the update files. [docs/releasing.md](../../docs/releasing.md) has the secrets it needs and how to cut a
release, including from your own Mac: `node scripts/release-files.ts upload v<version>` (in this folder) checks the
built files and creates the release with all of them.

## Quitting

⌘Q (the Kothar menu's Quit, or the Dock's), ⌘W and the window's close button ask "Quit Kothar?" first
(`src/quit-confirm.ts`): ⌘W and the close button quit the whole app, as Kothar has one window. It's a native dialog on
the window, so it shows even when the page is hung or blank; Return quits, Esc cancels and leaves everything running.
When chats are working, it says how many and that quitting stops them. Pressing ⌘Q or ⌘W again while it's open does
nothing more; after a yes, another ⌘Q offers "Force quit?" as before.

No question for quits already decided or not the user's: the update notice's Restart, Settings' Restart, a signal
(Ctrl+C on `npm run desktop`), and the Mac logging out, restarting or shutting down (`powerMonitor`'s `shutdown`, which
Electron sends on macOS only for `NSWorkspaceWillPowerOffNotification`). A logout while the question is open closes it
and quits.

## Computers

The window can show a Kothar running on the user's own server instead of this Mac (self-host; the server side is
`kothar server …`). Nothing of it runs until a server is added: with no `servers.json`, start costs one `existsSync`,
and there's no broker, no ssh and no file read.

- **The list** (`src/servers.ts`): `servers.json` in the app's userData folder, mode `0600`, written to a temp file and
  renamed. Each entry holds the device token its server issued. A damaged file is kept aside as
  `servers.damaged-<time>.json` and the list starts empty.
- **Pairing**: over Tailscale (`src/pairing.ts`), `GET /.well-known/kothar`, then `POST /pair` with the one-time code;
  https only, except to this Mac's loopback, and redirects are never followed. Over SSH (`src/ssh.ts`), the user's own
  `ssh … -- <host> "sh -c '…kothar server pair --issue --json --name-stdin'"` (the kothar in `~/.local/bin`, else on
  PATH), with `{"name":"<this Mac>"}` as one line on stdin and the token read from stdout. The name is never an
  argument, since the server's login shell parses those. "Not installed" (127), "not running" and "not running as a
  server" each get their own message.
- **SSH**: the host is checked (never a leading `-`, spaces or control characters) and comes after `--`; ssh runs from
  an argument list, never a shell, with `BatchMode=yes`, so it never prompts: keys and ssh-agent only, and an unknown or
  changed host key ends in a message to check it in Terminal (host key checking is never turned off). The user's
  `~/.ssh/config` can't turn that child into something else: `-a -x`, `ControlMaster=no`, `ControlPath=none`,
  `RemoteCommand=none` and `ForkAfterAuthentication=no` (left out, once ssh says it doesn't know it, for an ssh older
  than 8.7). `-p` is passed only for a port other than 22, so a `Port` set there for the host holds. The tunnel is `ssh -N -L 127.0.0.1:<free port>:127.0.0.1:<server port>` with `ExitOnForwardFailure` and
  `ServerAliveInterval`; it starts again with backoff after a drop, at once when the Mac wakes and the link is dead,
  and ends with the app or when the window switches away. A forward that fails gets a new port at once twice at most,
  then the same backoff with a message (the user's own `LocalForward` for that host, held by another ssh, fails every
  time). Only the child Kothar started is stopped.
- **The broker** (`src/broker.ts`): while the window shows a server, a relay on `127.0.0.1:<random port>` carries its
  socket and file routes there, adding the device token and the Origin that server expects. It takes only the window:
  exact Host and Origin, and its own token on every socket and request, before anything is sent on; only the core's
  known routes; no cookies, hop-by-hop or `Tailscale-User-*` headers; capped messages with backpressure. Fonts come
  from this Mac's core, since the window draws with the Mac's fonts.
- **Slow and dead links** (`src/broker.ts`): the broker pings the server's socket every 5 s and ends it once nothing at
  all has come back for 25 s; an SSH tunnel is then checked at once. So a server that's only held up for 20 s (an
  overloaded machine) keeps its connection and its tunnel, and a dead link shows within about 30 s, not the 45-60 s
  ssh's own keepalive takes. A big snapshot on a slow link isn't cut off. Big sends go in 64 KB parts so a ping fits
  between two, but it still waits behind parts held in buffers the broker can't see (ssh's window alone holds about
  2 MB). So bytes not yet known to have arrived, uploads included, add their time at 32 KB/s, up to 60 s in all: a link
  that dies during a big send shows within about 65 s. When the server closes, anything still queued for it is dropped
  and the window closes at once, with the server's own code (4401, signed out, included).
- **The window** never leaves its own page. Switches (`src/computers.ts`) run one at a time and the last one asked
  wins; quitting waits for the one running. The computer shown last is saved only as a hint: if `servers.json` can't
  be written, switching still works. Switching reloads it as
  `<ui>/?computer=<id>#token=<broker token>&core=ws://127.0.0.1:<broker port>`; This Mac is the core's own
  `<ui>/#token=<core token>`. Device tokens never reach the page: `window.kothar.servers` (the preload) returns
  computers and states without them, and answers only the window's own main frame.

- **In the window** (`packages/ui/src/computers/`, loaded on demand): a quiet This Mac row in the sidebar's footer until
  it's opened or a server is listed, then This Mac, each server with its status dot, and Add a computer (over SSH or
  Tailscale). A state short of connected shows under the server's row with Back to This Mac. While the window shows a
  server, the Mac's folder and file pickers aren't offered (they'd give Mac paths), and paths are typed instead.

`node scripts/bench-broker.ts` (in this folder) measures the delay the broker adds to a streamed reply.

## Updates

The packaged app checks GitHub Releases (`src/updates.ts`, with `electron-updater`), reading `latest-mac.yml` from the
newest release that isn't a pre-release, only when the user asks: Check now in Settings → General → Updates, or Kothar →
Check for Updates…. With **Check for updates automatically** on (off by default, saved as `auto` in `updates.json` in
the app's userData folder; installs from before it have no key, so it's off for them too, since Kothar sends nothing
implicitly), it also checks 10 seconds after it starts and then every 4 hours. Those checks are silent.
Nothing downloads or installs until the user says so: `autoDownload` and `autoInstallOnAppQuit` stay off.

- **The notice:** a newer version shows "Kothar X.Y.Z is available" at the top of the chat pane, with Update, Not now
  and a link to the release notes. It shows at most once per version: a later check finding the same version changes
  nothing, and only a version newer than any shown so far pops up mid-session. One left undecided is asked about once
  more on the next launch.
- **Update** downloads the zip with progress in the notice, then offers Restart (saying how many running chats it
  stops) or Restart later, which installs on the next quit. Restart quits the normal way, without asking "Quit Kothar?",
  stopping engines first, then installs and relaunches.
- **Not now** saves the version as declined, and it's never offered by itself again. Settings → General → Updates shows
  the version, what the last check found, Check now, and Update for any version found, declined or not. Kothar → Check
  for Updates… opens the notice even for a declined version, and answers "You're up to date" or the error.
- Errors (offline, a release without `latest-mac.yml`) are only logged, unless the user asked from the menu.
- Only the packaged app runs the updater. `npm run desktop` and the browser tab show no notice or Updates section.
- Squirrel.Mac installs an update only if it's signed by the same Developer ID as the running app, so an ad-hoc build
  never updates, and every release must be signed and notarized.
- `electron-builder.config.cjs`'s `publish` entry writes `Contents/Resources/app-update.yml` (where to look) into the
  app and makes `latest-mac.yml`; `--publish never` (in `npm run package`) keeps electron-builder from uploading.
- The DMG is left out of `latest-mac.yml` (`dmg.writeUpdateInfo: false`): it's stapled after electron-builder would
  hash it, and the updater doesn't use it.
- The declined version is saved in `updates.json` in the app's Electron folder (`~/Library/Application Support/Kothar
  Desktop`), not Kothar's main folder.

## What's in the bundle

`electron-builder` signs every Mach-O file inside Kothar.app with the same identity:

- the main binary
- the four `Kothar Helper` apps (plain, GPU, Renderer, Plugin)
- Electron Framework and its `chrome_crashpad_handler`, `app_shim_loader`, `libffmpeg` and `libvk_swiftshader`
- Squirrel, Mantle, ReactiveObjC and ShipIt

The app's `node_modules` (`scripts/stage.mjs`) is plain JavaScript, with no native modules.

Kothar never starts a program from inside its bundle. Engines (`claude`, `pi`, `codex`, `opencode`), `git`,
`sandbox-exec`, `open` and extensions' MCP servers come from the Mac or the user's PATH, keep their own signatures, and
aren't affected by Kothar's entitlements.
