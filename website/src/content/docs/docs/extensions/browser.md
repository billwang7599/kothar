---
title: Browser
description: Agents browse in your own Chrome, with your logins, in the background, and hand a tab to you when a page needs you.
---

**Browser** is part of Kothar. Agents browse in your own Chrome, with your logins. It's off until you turn it on in
**Settings → Browser** and connect Chrome once. Then it works in every space, with nothing to set up per space.

## How it works

- Agents work **in the background**. Chrome never comes to the front, takes your keyboard or switches the tab you're
  on because of them.
- **Chrome doesn't have to be open.** When an agent needs it and it's closed, or running with no window, Kothar opens
  it in the background and carries on. Kothar never opens it otherwise, such as when Kothar itself starts. On Windows
  it opens minimized; on Linux it opens a window, and your desktop decides where that goes.
- Agents' tabs sit in one blue **Kothar** tab group (or, without the Kothar extension, in **Kothar** windows behind
  your work), each tab its space's: a space's agents use only their own, and never see or touch your other tabs. Drag
  a tab out to take it back. When Chrome restarts and brings that group back just as it was, its tabs are still the
  agents'. If anything in it changed, or without the Kothar extension, they're yours to close.
- **The group starts folded and stays as you leave it**, folded or open, also when it's made again or Chrome restarts.
  Showing you a tab opens it.
- **Agents' tabs close by themselves.** While an agent works, a tab it has moved on from closes after about 5 minutes.
  When it ends its turn, its extra tabs close and the one it's using stays for your next message, for about 30 minutes.
  When a subagent finishes, or you delete a space, all its tabs close. An agent that comes back to a closed
  tab is told its address, so it can open it again.
- **What never closes on you:** a tab you're looking at, were asked to look at, or dragged out of the group, and one
  still saving a download. A tab with text typed and not sent stays longer: up to 12 hours for the one the agent ended
  its turn on, 30 minutes for one it moved on from while working. Without the Kothar extension, a tab an agent clicked
  or typed in may stay open until you close it: Chrome can't say whether you're on it.
- Chrome shows a **Kothar started debugging this browser** bar while an agent is using a tab. It's Chrome's own, and
  Kothar can't hide it, but Kothar lets go of a tab about 20 seconds after an agent last used it, and the bar goes with
  the last one. The tab stays open, and the agent picks it up again when it needs it. A tab with an open dialog, a
  download under way or a page from your computer keeps the bar longer. Without the extension, the bar is there for as
  long as Kothar is connected.
- Sites never show you a prompt for an agent's tab. Asks for notifications, your location, camera, microphone or
  clipboard are turned down, a file picker never opens (agents fill a file field directly, and ask you first), and a
  page never asks **Leave site?**. The agent is told what was turned down.
- **Downloads** go to the space's `downloads` folder, never your own Downloads, and the agent is told where each file
  is and how big it is. One you start yourself, in a tab no agent is using, goes where Chrome puts yours.
- When a page needs you, such as a sign-in, a CAPTCHA or a payment, or the agent wants to show you something, you get
  **one notice** in Kothar. Click **Show tab** when you're ready; the tab comes forward then. Do it there and click
  **Done**, and the agent carries on.
- A pop-up window that an agent's page opens, such as **Sign in with Google**, stays that agent's too, until it
  closes. It's the site's own window, so Chrome may bring it forward.
- Agents never ask you for passwords or codes. You type them yourself, in Chrome.

## What agents can do

Agents read a page as short lines of text, with a ref such as `e12` for each thing they can click or type into. They
can:

- **Open, read and act on pages:** open an address (or go back, forward, reload), read the page in parts, click,
  type, pick from lists, press keys, upload a file (it always asks you first), switch and close tabs, and take a
  screenshot when how it looks matters.
- **Find text on a page:** the lines that hold it, with the refs to act on.
- **Read the page's console:** logs, warnings, errors and uncaught exceptions since the page loaded, the way
  DevTools shows them. Useful when an agent is checking a web app it's building.
- **Read the page's requests:** each request's method, status, type, address, time and size, only the failed ones, or
  one request in full with its response body.
- **Send a DevTools command** to their own tab for anything else. Reading or changing your cookies, and anything
  past the agent's own tab, is refused; anything out of the ordinary asks you first.

Nothing is recorded until an agent asks. The first time it asks for the console or the requests on a tab, Chrome
hands over what the page logged so far, and requests the page already made are listed from its own timing records
(without their bodies). From then on Kothar keeps the newest 200 of each for that tab, in memory, until the tab goes
to a new page. Nothing is sent anywhere but to the agent that asked.

Agents get a page as soon as it's ready: once its content has loaded and its network has been quiet for a moment. A
connection the page keeps open (live updates, a chat widget) stops counting after half a second, and a page that keeps
streaming in is read 3 seconds after it arrived.

## Connect Chrome

You set this up once. After that Chrome stays connected through Kothar restarts, Chrome restarts and reboots, and
never asks again.

1. Click **Open extensions page** in **Settings → Browser**, and turn on **Developer mode** at the top of the page.
   (On Windows and Linux, Chrome won't open that page from another app: copy `chrome://extensions` into its address
   bar.)
2. Click **Show in Finder** (**Show folder** on Windows and Linux) and drag the Kothar extension folder onto Chrome's
   extensions page. Chrome adds it straight away.

If dragging doesn't work, open **Can't drag it?**, click **Load unpacked** in Chrome and pick the folder shown there.
Chrome's folder picker hides it: press **⌘⇧G** in the picker and paste the path (**Ctrl+L** on Linux; on Windows,
paste it into the picker's address bar).

That's it: the Kothar extension pairs with Kothar by itself and the page turns **Connected**. Kothar lets Chrome ask
it for the pairing code (a native messaging host that only the Kothar extension can reach), so there's nothing to
paste. On Windows, or if Chrome doesn't connect within a few seconds, open **Pair by hand**, click the Kothar
extension's icon in Chrome and paste the code shown there.

**Settings → Browser** says what's going on, and agents hear the same:

- **Chrome isn't connected now:** Chrome is closed or has no window. Nothing to do: Kothar opens it when an agent
  needs it.
- **Chrome is open, but its Kothar extension didn't connect:** Kothar opened Chrome, but the extension there is off,
  removed or stuck. Turn it on or click its reload button at `chrome://extensions`. Kothar doesn't open Chrome again
  for five minutes, or until it connects.
- **Kothar can't find Chrome to open it**, or **Chrome didn't start:** open it yourself and it connects on its own.
- **Chrome is picking up the new pairing code:** you clicked **New code**. Chrome reconnects with it by itself. (If
  it can't pair by itself, the page says to paste the new code into the Kothar extension.)
- **Another app is using port …:** often a second copy of Kothar. Quit it and Chrome reconnects, or click **Use
  another port**.
- **Chrome runs an old copy of the Kothar extension from another folder:** Chrome loaded it from somewhere other than
  Kothar's folder (a copy in Downloads, say), so Kothar's updates never reach it. Add Kothar's folder with the two
  steps above: it takes the old copy's place, so there's nothing to remove first.
- **The Kothar extension in Chrome is an older copy:** a very old copy can't reload itself. Open
  `chrome://extensions` and click Kothar's reload button. Newer copies reload themselves.

## Without the extension

Chrome 144 and later can let Kothar in with no extension, under **Use Chrome without the extension** in **Settings →
Browser**. The catch: Chrome asks **Allow?** once **each time it starts**, so it isn't set up once for good.

1. Click **Connect Chrome**. Kothar opens `chrome://inspect/#remote-debugging` in Chrome.
2. Turn on **Allow remote debugging** there. Kothar finds it on its own.
3. Click **Allow** when Chrome asks. **Settings → Browser** turns **Connected**.

Kothar doesn't open Chrome by itself this way: Chrome would come to the front to ask **Allow?**. Open it yourself
when an agent asks.

Each agent tab then opens in a **Kothar** window of its own, behind your work. After Chrome restarts, the first agent
that needs it waits a few seconds for your **Allow**, and you get one notice if Chrome is still asking; then the
agent carries on with other work and tries again later.

On a Mac, Kothar reads a small file in Chrome's folder to find it. If macOS asks, allow Kothar to read other apps'
data, or allow it under **Files & Folders** in the Mac's **Privacy & Security** settings.

- **Not open:** Chrome is closed, or its switch is off. Kothar connects again when an agent needs Chrome.
- **Click Allow in Chrome:** Chrome is waiting for you to let Kothar in.
- **Chrome didn't let Kothar in:** you clicked **Don't allow**, or closed the prompt. Click **Try again**.
- **Too old:** this Chrome has no Remote debugging switch. Update Chrome, or use the Kothar extension.

**Stop Chrome asking: use the Kothar extension** on that page moves you to the extension.

If you installed Browser from the Marketplace while it was a community extension, Kothar's own takes over with your
settings, and the Chrome extension you loaded keeps working: same folder, same pairing code.

## Settings

**Settings → Browser**:

- **Ask before each browser action:** everything an agent does in the browser waits for your approval. Off by default.
- **Allow downloads automatically:** files agents download are saved in the space's `downloads` folder. On by
  default; off, downloads are turned down and the agent is told so. Either way, sites never show you a prompt.
