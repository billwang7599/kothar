#!/bin/sh
# Installs Kothar's server for your user and starts it as a service: a systemd user service on Linux, a launchd agent
# on macOS. No sudo; it never changes anything outside your home folder. Running it again changes nothing that's
# already right.
#
#   sh install-server.sh --from kothar-server-0.6.0.tar.gz   (or --from <the unpacked folder>)
#   sh install-server.sh --from … --dry-run                  says what it would do and writes nothing
#   sh install-server.sh --from … --no-start                 installs, but leaves the service off
#   sh install-server.sh --from … --engines codex,opencode   then installs these engines (none: no engines)
#   sh install-server.sh --uninstall                         stops the service and removes what this script put here;
#                                                            your chats, settings and paired computers stay
#
# Engines aren't part of Kothar: each comes from its maker. In a terminal, it lists them at the end and asks which to
# install (Enter for none); kothar server engines install shows each maker's command and asks before running it.
#
# There's no download yet: build the server from a clone with `npm run package:server` and copy the .tar.gz here.
#
# What goes where:
#   ~/.local/lib/kothar-server/<version>/   the server (current -> the one in use; the one before it is kept, older
#                                           versions are removed once the new one answers, never with --no-start)
#   ~/.local/bin/kothar                     the kothar command (a two-line launcher this script writes)
#   ~/.config/systemd/user/kothar-server.service, or ~/Library/LaunchAgents/com.kothar.server.plist
# Kothar's own data (chats, settings, paired computers) stays in its main folder and is never touched here.
set -eu

NODE_MAJOR=26
MARKER='# kothar-server launcher (made by install-server.sh)'
UNIT_NAME=kothar-server.service
AGENT_LABEL=com.kothar.server

say() { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }
die() {
  warn "$1"
  exit "${2:-1}"
}

from=''
dry=0
start=1
uninstall=0
engines=''
while [ $# -gt 0 ]; do
  case "$1" in
    --from)
      [ $# -ge 2 ] || die 'install-server: --from needs a file or folder.' 2
      from=$2
      shift 2
      ;;
    --from=*)
      from=${1#--from=}
      shift
      ;;
    --dry-run)
      dry=1
      shift
      ;;
    --no-start)
      start=0
      shift
      ;;
    --uninstall)
      uninstall=1
      shift
      ;;
    --engines)
      [ $# -ge 2 ] || die 'install-server: --engines needs a list, such as claude-code,codex (or none).' 2
      engines=$2
      shift 2
      ;;
    --engines=*)
      engines=${1#--engines=}
      shift
      ;;
    -h | --help)
      sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "install-server: unknown option $1. Run with --help." 2 ;;
  esac
done

case "$engines" in
  *[!a-z0-9,-]*) die "install-server: --engines takes engine names with commas between, such as claude-code,codex (or none)." 2 ;;
esac

[ "$uninstall" = 1 ] || [ -n "$from" ] || die "There's no Kothar server download yet. Build one from a clone with: npm run package:server
Copy the .tar.gz it makes to this computer, then run: sh install-server.sh --from kothar-server-<version>.tar.gz" 2

: "${HOME:?install-server needs HOME to be set}"
os=${KOTHAR_INSTALL_OS:-$(uname -s)}
case "$os" in
  Linux | Darwin) ;;
  *) die "Kothar's server runs on Linux or macOS, not $os." ;;
esac

# --- Stopping on macOS ---

# Waits until launchd no longer finds the agent in the domain $1; fails if it still does after 100 s. bootout only asks
# the server to stop and returns at once: the plist gives it 90 s to finish before launchd kills it (5 s under a plist
# from before), and launchctl print finds it until it has gone.
agent_gone() {
  waits=0
  while launchctl print "$1/$AGENT_LABEL" >/dev/null 2>&1; do
    waits=$((waits + 1))
    [ "$waits" -le 200 ] || return 1
    sleep 0.5
  done
}

# --- Uninstall ---

# Only what this script makes: the service, its own kothar launcher (by its marker), and real Kothar server folders
# under ~/.local/lib/kothar-server (never through a link). Kothar's main folder, with chats, settings and paired
# computers, is left as it is, and said where, so removing it is the user's own choice.
if [ "$uninstall" = 1 ]; then
  lib="$HOME/.local/lib/kothar-server"
  bin="$HOME/.local/bin/kothar"
  found=0
  # Why the server may still be running, and what to run then. Its files go either way.
  running=''
  if [ "$os" = Linux ]; then
    unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT_NAME"
    data="${XDG_DATA_HOME:-$HOME/.local/share}/kothar"
    if [ -e "$unit" ]; then
      found=1
      systemctl --user disable --now "$UNIT_NAME" 2>/dev/null ||
        running="this login couldn't reach your systemd user manager to stop it. From a normal SSH login run: systemctl --user stop $UNIT_NAME"
      rm -f -- "${unit:?}"
      systemctl --user daemon-reload 2>/dev/null || true
    fi
  else
    plist="$HOME/Library/LaunchAgents/$AGENT_LABEL.plist"
    data="$HOME/Library/Application Support/Kothar"
    if [ -e "$plist" ]; then
      found=1
      domain="gui/$(id -u)"
      if launchctl print "$domain/$AGENT_LABEL" >/dev/null 2>&1; then
        say "Stopping Kothar's server. If replies are running, this can take up to 90 s."
      fi
      launchctl bootout "$domain/$AGENT_LABEL" 2>/dev/null || true
      if ! agent_gone "$domain"; then
        running="it hadn't stopped after 100 s. If launchctl print $domain/$AGENT_LABEL still finds it, run: launchctl bootout $domain/$AGENT_LABEL"
      elif ! launchctl print "$domain" >/dev/null 2>&1; then
        # Not finding the agent says nothing when launchd can't look in the domain at all (ssh with no one logged in).
        running="this login couldn't reach launchd to stop it. In Terminal on this Mac, logged in as $(id -un), run: launchctl bootout $domain/$AGENT_LABEL"
      fi
      rm -f -- "${plist:?}"
    fi
  fi
  if [ -e "$bin" ] || [ -L "$bin" ]; then
    if grep -qF "$MARKER" "$bin" 2>/dev/null; then
      found=1
      rm -f -- "${bin:?}"
    else
      warn "Left $bin: it isn't Kothar's server launcher."
    fi
  fi
  if [ -L "$lib" ] || [ -L "$HOME/.local/lib" ] || [ -L "$HOME/.local" ]; then
    warn "Left $lib: it's reached through a link, so nothing there was removed."
  elif [ -d "$lib" ]; then
    found=1
    for old in "$lib"/*; do
      [ -L "$old" ] && rm -f -- "${old:?}" && continue
      [ -d "$old" ] && [ -f "$old/VERSION" ] && [ -f "$old/lib/kothar.mjs" ] && rm -rf -- "${old:?}"
    done
    rmdir "$lib" 2>/dev/null || warn "Left $lib: it holds files that aren't a Kothar server."
  fi
  if [ "$found" = 0 ]; then
    say "Kothar server isn't installed here: nothing to remove."
  elif [ -z "$running" ]; then
    say "Removed Kothar server. Nothing of it runs now."
  else
    say "Removed Kothar server."
    warn "It may still be running: $running"
  fi
  [ ! -d "$data" ] || say "Your chats, settings and paired computers are still in $data. Delete that folder yourself to remove them too."
  exit 0
fi

# --- Node.js ---

node_bin=$(command -v node 2>/dev/null || true)
[ -n "$node_bin" ] || die "Kothar's server needs Node.js $NODE_MAJOR or newer, and there's none here. Install it (nodejs.org), then run this again."
node_version=$("$node_bin" -p 'process.versions.node' 2>/dev/null || echo 0)
[ "${node_version%%.*}" -ge "$NODE_MAJOR" ] 2>/dev/null ||
  die "Kothar's server needs Node.js $NODE_MAJOR or newer; this one is $node_version. Update it (nodejs.org), then run this again."
# The service starts with a short PATH, so the launcher names this node by its full path.
case "$node_bin" in
  /*) ;;
  *) node_bin=$(cd "$(dirname "$node_bin")" && pwd)/$(basename "$node_bin") ;;
esac

# --- The server to install ---

work=$(mktemp -d "${TMPDIR:-/tmp}/kothar-install.XXXXXX")
cleanup() { rm -rf "${work:?}"; }
trap cleanup EXIT INT TERM

if [ -d "$from" ]; then
  src=$(cd "$from" && pwd)
elif [ -f "$from" ]; then
  case "$from" in
    *.tar.gz | *.tgz) ;;
    *) die "install-server: $from isn't a .tar.gz from npm run package:server." 2 ;;
  esac
  mkdir "$work/unpacked"
  tar -xzf "$from" -C "$work/unpacked" || die "install-server: couldn't unpack $from."
  src="$work/unpacked/kothar-server"
else
  die "install-server: $from doesn't exist." 2
fi
for need in VERSION lib/kothar.mjs service/kothar-server.service service/com.kothar.server.plist; do
  [ -e "$src/$need" ] || die "install-server: $from isn't a Kothar server build (it has no $need)."
done
version=$(tr -d ' \n' <"$src/VERSION")
case "$version" in
  '' | *[!0-9A-Za-z.+-]*) die "install-server: $from has a version Kothar can't read." ;;
esac

lib="$HOME/.local/lib/kothar-server"
dest="$lib/$version"
bin="$HOME/.local/bin/kothar"
changed=0

# Puts the file $1 at $2 with mode $3 only when it differs, atomically; sets changed=1 when it does (or would).
put() {
  if [ -f "$2" ] && cmp -s "$1" "$2"; then return 0; fi
  changed=1
  if [ "$dry" = 1 ]; then
    say "Would write $2"
    return 0
  fi
  mkdir -p "$(dirname "$2")"
  cp "$1" "$2.tmp.$$"
  chmod "$3" "$2.tmp.$$"
  mv -f "$2.tmp.$$" "$2"
}

# Someone else's kothar command is checked before anything is copied, so a refusal leaves everything as it was.
if [ -e "$bin" ] || [ -L "$bin" ]; then
  grep -qF "$MARKER" "$bin" 2>/dev/null || die "$bin is already there and isn't Kothar's server launcher. Move it, then run this again."
fi

# --- Copy the server in ---

if [ -d "$dest" ] && diff -rq "$src" "$dest" >/dev/null 2>&1; then
  say "Kothar server $version is already installed."
elif [ "$dry" = 1 ]; then
  say "Would install Kothar server $version in $dest"
  changed=1
else
  mkdir -p "$lib"
  rm -rf "${dest:?}.new.$$"
  cp -R "$src" "$dest.new.$$"
  if [ -d "$dest" ]; then mv "$dest" "$dest.old.$$"; fi
  mv "$dest.new.$$" "$dest"
  rm -rf "${dest:?}.old.$$"
  say "Installed Kothar server $version in $dest"
  changed=1
fi
previous=$(readlink "$lib/current" 2>/dev/null || true)
previous=${previous%/}
if [ "$previous" != "$version" ]; then
  if [ "$dry" = 1 ]; then say "Would use $version as the current server"; else ln -sfn "$version" "$lib/current"; fi
  changed=1
fi

# --- Older versions ---

# Keeps the version now in use and the one it replaced, and removes older Kothar versions. Runs only once the service
# has restarted and answered as this version (a server never restarted, after --no-start or without systemd, still runs
# from an older folder), and only when the version in use changed. Only real folders right inside $lib holding a Kothar
# build (a VERSION file and lib/kothar.mjs, neither a link), and never through a link: if $lib or a folder above it in
# ~/.local is a link, nothing is removed.
# With "count", removes nothing and sets older to how many it would remove.
prune() {
  older=0
  for parent in "$HOME/.local" "$HOME/.local/lib" "$lib"; do
    [ ! -L "$parent" ] || return 0
  done
  [ -d "$lib" ] || return 0
  for old in "$lib"/* "$lib"/.[!.]* "$lib"/..?*; do
    [ -d "$old" ] && [ ! -L "$old" ] || continue
    name=${old##*/}
    [ "$name" != current ] && [ "$name" != "$version" ] && [ "$name" != "$previous" ] || continue
    # However current is spelled, never the folder it points to.
    [ ! "$old" -ef "$lib/current" ] || continue
    [ -f "$old/VERSION" ] && [ ! -L "$old/VERSION" ] && [ -f "$old/lib/kothar.mjs" ] && [ ! -L "$old/lib" ] && [ ! -L "$old/lib/kothar.mjs" ] || continue
    old_version=$(tr -d ' \n' <"$old/VERSION" 2>/dev/null || true)
    older=$((older + 1))
    if [ "${1:-}" = count ]; then
      :
    elif [ "$dry" = 1 ]; then
      say "Would remove Kothar server ${old_version:-$name} ($old)"
    else
      rm -rf -- "${old:?}"
      say "Removed Kothar server ${old_version:-$name} ($old)"
    fi
  done
}

# --- The kothar command ---

quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
{
  say '#!/bin/sh'
  say "$MARKER"
  say "KOTHAR_EXTENSIONS_DIR=$(quote "$lib/current/extensions") exec $(quote "$node_bin") $(quote "$lib/current/lib/kothar.mjs") \"\$@\""
} >"$work/kothar"
put "$work/kothar" "$bin" 755
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) warn "Note: ~/.local/bin isn't on your PATH. Add it to run kothar by name (the service doesn't need it)." ;;
esac

# --- Checks for Linux's sandbox ---

if [ "$os" = Linux ]; then
  # Where the server looks too (engine-path.ts): this PATH, then the usual folders a user installs to. Over a
  # non-interactive ssh, ~/.local/bin often isn't on PATH, though the server finds a bwrap there.
  bwrap_bin=$(PATH="$PATH:$HOME/.local/bin:$HOME/bin:/usr/local/bin" command -v bwrap 2>/dev/null || true)
  if [ -z "$bwrap_bin" ]; then
    warn "Bubblewrap isn't installed, so Kothar will refuse every send. Install it: sudo apt install bubblewrap (or your system's package). Without sudo, put a bwrap 0.5.0 or newer at ~/.local/bin/bwrap, then run: systemctl --user restart $UNIT_NAME"
  elif ! "$bwrap_bin" --ro-bind / / --dev /dev --proc /proc true >/dev/null 2>&1; then
    if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ]; then
      warn "Ubuntu's AppArmor stops bubblewrap, so Kothar will refuse every send. Allow it once: printf 'abi <abi/4.0>,\\ninclude <tunables/global>\\nprofile bwrap $bwrap_bin flags=(unconfined) {\\n  userns,\\n}\\n' | sudo tee /etc/apparmor.d/bwrap && sudo systemctl reload apparmor"
    else
      warn "Bubblewrap can't make a sandbox here (user namespaces are off, or this is a container), so Kothar will refuse every send. Turn on unprivileged user namespaces: sudo sysctl -w kernel.unprivileged_userns_clone=1"
    fi
  fi
fi

# --- The service ---

# Older versions stay when the server isn't confirmed on this one: it may still run from one of them.
keep_old() {
  [ "$previous" != "$version" ] || return 0
  prune count
  if [ "$older" -gt 0 ]; then say "Kept older Kothar server versions: $1"; fi
}

install_changed=$changed
changed=0
if [ "$os" = Linux ]; then
  unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT_NAME"
  put "$src/service/kothar-server.service" "$unit" 644
  if [ "$dry" = 1 ] && [ "$changed" = 1 ]; then cat "$src/service/kothar-server.service"; fi
  if [ "$changed" = 1 ] || [ "$install_changed" = 1 ]; then verb=restart; else verb=start; fi
  if [ "$dry" = 1 ]; then
    say "Would run: systemctl --user daemon-reload, enable $UNIT_NAME$([ "$start" = 1 ] && printf ', %s it' "$verb")"
  elif ! systemctl --user show-environment >/dev/null 2>&1; then
    warn "This login can't reach your systemd user manager, so the service wasn't started. From a normal SSH login run: systemctl --user daemon-reload && systemctl --user enable --now $UNIT_NAME"
    start=0
  else
    systemctl --user daemon-reload
    systemctl --user enable --quiet "$UNIT_NAME"
    # A server installed before may be running replies: a restart stops them (sessions don't carry over).
    if [ "$start" = 1 ] && [ "$verb" = restart ] && [ -n "$previous" ]; then
      say "Restarting Kothar's server. Replies running now stop where they got to (what they wrote so far is kept)."
    fi
    if [ "$start" = 1 ]; then systemctl --user "$verb" "$UNIT_NAME"; fi
  fi
  if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" = no ]; then
    warn "Lingering is off, so Kothar stops when you log out. To keep it running, once: sudo loginctl enable-linger $(id -un)
Without sudo, ask whoever runs this computer to run that for you: until then Kothar runs only while you're logged in here."
  fi
else
  agent_dir="$HOME/Library/LaunchAgents"
  plist="$agent_dir/$AGENT_LABEL.plist"
  [ "$dry" = 1 ] || mkdir -p "$HOME/Library/Logs/Kothar"
  # @HOME@ filled in without sed, so a home folder with any character in its name is fine.
  fill() { HOME_PATH=$HOME awk '{ while ((i = index($0, "@HOME@")) > 0) $0 = substr($0, 1, i - 1) ENVIRON["HOME_PATH"] substr($0, i + 6); print }' "$1"; }
  fill "$src/service/com.kothar.server.plist" >"$work/agent.plist"
  put "$work/agent.plist" "$plist" 644
  domain="gui/$(id -u)"
  # $1: the launchctl command that failed, to run again.
  mac_start_failed() {
    keep_old "the new one didn't start."
    die "launchd couldn't start Kothar's server (its reason is above). Try again with: $1"
  }
  if [ "$start" = 0 ]; then
    :
  elif [ "$dry" = 1 ]; then
    say "Would load $AGENT_LABEL with launchctl"
  elif launchctl print "$domain/$AGENT_LABEL" >/dev/null 2>&1; then
    if [ "$changed" = 1 ] || [ "$install_changed" = 1 ]; then say "Restarting Kothar's server. If replies are running, this can take up to 90 s."; fi
    if [ "$changed" = 1 ]; then
      # Until the old server has gone, bootstrap fails.
      launchctl bootout "$domain/$AGENT_LABEL" 2>/dev/null || true
      if ! agent_gone "$domain"; then
        keep_old "the old server didn't stop."
        die "The old Kothar server still hadn't stopped after 100 s, so the new one wasn't started. Once launchctl print $domain/$AGENT_LABEL no longer finds it, run: launchctl bootstrap $domain $plist"
      fi
      launchctl bootstrap "$domain" "$plist" || mac_start_failed "launchctl bootstrap $domain $plist"
    elif [ "$install_changed" = 1 ]; then
      # kickstart -k returns only once the old server has gone, so the wait for the new one below starts after it.
      launchctl kickstart -k "$domain/$AGENT_LABEL" || mac_start_failed "launchctl kickstart -k $domain/$AGENT_LABEL"
    fi
  else
    launchctl bootstrap "$domain" "$plist" || mac_start_failed "launchctl bootstrap $domain $plist"
  fi
  warn "On a Mac, the server uses the same main folder and port as the Kothar app, so only one can run at a time. Use it on a Mac you don't run the app on."
fi

# --- Engines ---

# The engines' own installers, through kothar server engines install (never sudo). Kothar's server stays installed
# whatever happens here: a failed engine only says so.
offer_engines() {
  if [ -n "$engines" ]; then
    [ "$engines" != none ] || return 0
    picked=$(printf '%s' "$engines" | tr ',' ' ')
    if [ "$dry" = 1 ]; then
      say "Would install engines: $picked"
      return 0
    fi
    yes=--yes
  elif [ "$dry" = 1 ]; then
    return 0
  elif [ -t 0 ] && [ -t 1 ]; then
    say ''
    "$bin" server engines || true
    printf 'Engines to install now, by name with spaces between (Enter for none): '
    read -r picked || picked=''
    case "$picked" in
      *[!a-z0-9\ -]*) warn "That isn't a list of engine names. Install them later with: kothar server engines install <name>"; return 0 ;;
    esac
    if [ -z "$picked" ]; then
      say 'No engines installed. Add one when you like: kothar server engines install <name>'
      return 0
    fi
    # Each maker's command is shown, and asked about, before it runs.
    yes=''
  else
    say ''
    say 'Kothar needs an engine (Claude Code, Codex…). See which: kothar server engines'
    return 0
  fi
  # One word per engine; only letters, digits and dashes got this far.
  # shellcheck disable=SC2086
  if ! "$bin" server engines install $yes $picked; then
    warn "Kothar's server is installed, but not every engine is (see above). Try again with: kothar server engines install <name>"
  fi
}

# --- Done ---

if [ "$dry" = 1 ]; then
  if [ "$start" = 0 ]; then keep_old "the service isn't restarted, so a running server may still use one."; elif [ "$previous" != "$version" ]; then prune; fi
  offer_engines
  exit 0
fi
if [ "$start" = 0 ]; then
  keep_old "the service wasn't restarted, so a running server may still use one."
  say "Installed. The service is off; start it when you like."
  offer_engines
  exit 0
fi
# Wait up to 15 s for the new version to answer. Another version answering isn't final yet: an old server can
# still answer while it closes (on macOS it finishes running replies first), so only the last answer counts.
restart_hint="systemctl --user restart $UNIT_NAME (Linux) or launchctl kickstart -k gui/$(id -u)/$AGENT_LABEL (macOS)"
tries=0
seen=none
while :; do
  if answer=$("$bin" server status 2>/dev/null); then
    case "$answer" in
      "Kothar server $version" | "Kothar server $version "* | "Kothar server $version
"*) seen=new; break ;;
      # No version: the server couldn't look its own up.
      "Kothar server" | "Kothar server
"*) seen=unknown ;;
      *) seen=other ;;
    esac
  else
    seen=none
  fi
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || break
  sleep 0.5
done
case "$seen" in
  none)
    keep_old "the new one didn't answer."
    warn "Kothar's server didn't answer after 15 s. See why with: journalctl --user -u $UNIT_NAME (Linux) or ~/Library/Logs/Kothar/server.log (macOS)"
    exit 1
    ;;
  unknown)
    say "$answer"
    keep_old "the server that answered didn't say which version it is."
    warn "A Kothar server answered but didn't say its version, so it may not be $version. Check with: kothar server status. If it isn't $version, run: $restart_hint"
    exit 1
    ;;
  other)
    say "$answer"
    keep_old "the server that answered isn't $version."
    warn "The Kothar server that answered isn't $version. Is another one running on its port, or is the old one still finishing a reply? Stop it or let it finish, then run: $restart_hint"
    exit 1
    ;;
esac
say "$answer"
if [ "$previous" != "$version" ]; then prune; fi
offer_engines
say ''
say 'Next, on your Mac: add this computer in Kothar over SSH (no code needed),'
say 'or share it on Tailscale with: kothar server expose --tailscale, then kothar server pair'
