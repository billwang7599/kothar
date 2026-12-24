---
title: Browser
description: Agents browse in your own Chrome, with your logins, and hand a tab to you when a page needs you.
---

**Browser** is part of Kothar. Agents browse in your own Chrome, with your logins, in one **Kothar** tab group,
through the Kothar Chrome extension. It's off until you turn it on in **Settings → Browser** and connect Chrome once.
Then it works in every space, with nothing to set up per space.

## How it works

- Agents' tabs are in one blue **Kothar** tab group in the Chrome window you used last, each tab its space's: a
  space's agents use only their own. Tabs open in the background, so nothing takes your focus.
- A pop-up window that an agent's page opens, such as **Sign in with Google**, stays that agent's too. Chrome can't
  put a pop-up window in a tab group, so it stays outside the group until it closes.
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

1. Click **Connect Chrome** in **Settings → Browser**. The page shows three steps and waits for Chrome.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder the page shows. Chrome's folder picker hides it: press **⌘⇧G** in the
   picker and paste the path, or click **Show in Finder** first.
4. Click the Kothar extension's icon in Chrome and paste the pairing code from the same page. It turns **Connected**.

You do this once. Agents get the browser tools from then on, in every space.

## When Chrome isn't there

**Settings → Browser** says what's going on, and agents hear the same:

- **Waiting for Chrome:** Chrome is closed, or the Kothar extension in it is off. Open Chrome and it reconnects on
  its own.
- **Chrome needs the new pairing code:** you clicked **New code**. Paste the new code into the Kothar extension.
- **Another app is using port …:** often a second copy of Kothar. Quit it and Chrome reconnects, or click **Use
  another port** and paste the new code.
- **The Kothar extension in Chrome is an older copy:** Kothar updated it, but Chrome hasn't loaded it. Open
  `chrome://extensions` and click Kothar's reload button. Newer copies reload themselves.

If you installed Browser from the Marketplace while it was a community extension, Kothar's own takes over with your
settings, and the Chrome extension you loaded keeps working: same folder, same pairing code.

## Settings

**Settings → Browser**:

- **Ask before each browser action:** each browser tool call waits for your approval. Off by default.
