---
title: Browser
description: Agents browse in your own Chrome, with your logins, and hand a tab to you when a page needs you.
---

**Browser** is part of Kothar. Agents browse in your own Chrome, with your logins, through the Kothar Chrome extension.
It's off until you turn it on in **Settings → Browser** and connect Chrome once. Then it works in every
space, with nothing to set up per space.

## How it works

- Agents' tabs are in one blue **Kothar** tab group in the Chrome window you used last, each tab its space's: a
  space's agents use only their own. Tabs open in the background, so nothing takes your focus.
- When a page needs you, such as a sign-in, a CAPTCHA or a payment, or the agent wants to show you something, its tab
  comes to the front. You do it there and click **Done**, and the agent carries on.
- Agents never ask you for passwords or codes. You type them yourself, in Chrome.

## Connect Chrome

1. Turn Browser on in **Settings → Browser**. It says **Connect Chrome to start** until Chrome is connected.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder **Settings → Browser** shows.
4. Click the Kothar extension's icon and paste the pairing code from the same page. It turns **Connected**.

If you installed Browser from the Marketplace while it was a community extension, Kothar's own takes over with your
settings, and the Chrome extension you loaded keeps working: same folder, same pairing code.

## Settings

**Settings → Browser** (its own page, not a row in Settings → Extensions):

- **Ask before each browser action:** each browser tool call waits for your approval. Off by default.
