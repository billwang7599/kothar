---
title: Browser
description: Agents browse in your own Chrome, with your logins, and hand a tab to you when a page needs you.
---

**Browser** is part of Kothar. Agents browse in your own Chrome, with your logins, with no extension to install.
It's off until you turn it on in **Settings → Browser** and connect Chrome once. Then it works in every space, with
nothing to set up per space.

## How it works

- Agents' tabs open in a **Kothar** window of their own, each tab its space's: a space's agents use only their own,
  and never see or touch your other tabs. Drag a tab to another window to take it back.
- Kothar holds one connection to Chrome. Chrome asks you **Allow?** once each time it starts, when an agent first
  needs it, and shows a bar while Kothar is connected.
- A pop-up window that an agent's page opens, such as **Sign in with Google**, stays that agent's too, until it
  closes.
- When a page needs you, such as a sign-in, a CAPTCHA or a payment, or the agent wants to show you something, its tab
  comes to the front. You do it there and click **Done**, and the agent carries on.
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

You need Chrome 144 or later.

1. Click **Connect Chrome** in **Settings → Browser**. Kothar opens `chrome://inspect/#remote-debugging` in Chrome.
2. Turn on **Allow remote debugging** there. Kothar finds it on its own.
3. Click **Allow** when Chrome asks. **Settings → Browser** turns **Connected**.

You do this once. Agents get the browser tools from then on, in every space. If Chrome didn't open the page, paste
`chrome://inspect/#remote-debugging` into its address bar.

On a Mac, Kothar reads a small file in Chrome's folder to find it. If macOS asks, allow Kothar to read other apps'
data, or allow it under **Files & Folders** in the Mac's **Privacy & Security** settings.

## When Chrome isn't there

**Settings → Browser** says what's going on, and agents hear the same:

- **Not open:** Chrome is closed, or its switch is off. Kothar connects again when an agent needs Chrome, and Chrome
  asks you **Allow?** once.
- **Click Allow in Chrome:** Chrome is waiting for you to let Kothar in. You also get a notification when an agent is
  waiting on it.
- **Chrome didn't let Kothar in:** you clicked **Don't allow**, or closed the prompt. Click **Try again**.
- **Too old:** this Chrome has no Remote debugging switch. Update Chrome, or use the Kothar extension.

## The Kothar extension

The Kothar Chrome extension is the other way in, under **Use the Kothar extension instead** in **Settings →
Browser**. It puts agents' tabs in one blue **Kothar** tab group in the window you used last, and Chrome stops asking
**Allow?**. It takes two more steps:

1. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the folder **Settings → Browser** shows. Chrome's folder picker hides it: press
   **⌘⇧G** in the picker and paste the path, or click **Show in Finder** first.

That's it: the extension pairs with Kothar by itself and the page turns **Connected**. Kothar lets Chrome ask it for
the pairing code (a native messaging host that only the Kothar extension can reach), so there's nothing to paste. On
Windows, or if Chrome doesn't connect within a few seconds, open **Pair by hand**, click the Kothar extension's icon
in Chrome and paste the code shown there.

If you paired the extension before, Kothar keeps using it. **Use Chrome without the extension** moves you to the
switch. With the extension:

- **Waiting for Chrome:** Chrome is closed, or the Kothar extension in it is off. Open Chrome and it reconnects on
  its own.
- **Chrome is picking up the new pairing code:** you clicked **New code**. Chrome reconnects with it by itself. (If
  it can't pair by itself, the page says to paste the new code into the Kothar extension.)
- **Another app is using port …:** often a second copy of Kothar. Quit it and Chrome reconnects, or click **Use
  another port**.
- **The Kothar extension in Chrome is an older copy:** Kothar updated it, but Chrome hasn't loaded it. Open
  `chrome://extensions` and click Kothar's reload button. Newer copies reload themselves.

If you installed Browser from the Marketplace while it was a community extension, Kothar's own takes over with your
settings, and the Chrome extension you loaded keeps working: same folder, same pairing code.

## Settings

**Settings → Browser**:

- **Ask before each browser action:** each browser tool call waits for your approval. Off by default.
