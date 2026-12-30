# Interactions

Every small moment in the app, written down once. The goal, in the maintainer's words: someone using Kothar should
think *"wow, they thought of something for every little interaction."* That doesn't mean more animation. It means
nothing blinks, jumps or flickers by accident, and each moment has been decided.

[DESIGN.md](DESIGN.md) holds the taste, the tokens and the [Kothar identity](DESIGN.md#kothar-identity).
[PATTERNS.md](PATTERNS.md) holds how views are laid out. This file holds how things **move and respond**: one entry
per micro-interaction, then an [audit](#audit-and-backlog) of where the app falls short today, ranked as a backlog.

## How sure we are

Only two rules are sourced: a spring with **bounce 0** is the safe default
([Apple, WWDC23](https://developer.apple.com/videos/play/wwdc2023/10158/)), written in Apple's form (`visualDuration`
and `bounce`), and things that open many times a day **don't animate open or closed** (Raycast). **Every duration,
distance and curve below is our own choice.** Change them freely, but change the token, not the call site.

## Motion tokens

One set of names, used in CSS (styles.css) and in Motion (controls.tsx). A component never writes a raw duration.

| Token | Value | Use |
|---|---|---|
| `--instant` | 0 ms | What opens dozens of times a day; anything under reduced motion |
| `--quick` | 80 ms | A fade-in on something that must not feel animated (menu content, a key cap lighting) |
| `--fast` | 150 ms | Press, colour changes, a hover wash fading out, chevrons, switches |
| `--base` | 220 ms | Default for anything else |
| `--slow` | 320 ms | Big layout moves: rows making room for a drag, a fold of many rows, a theme change |
| `--ease` | `cubic-bezier(0.16, 1, 0.3, 1)` | Ease-out: quick to arrive, slow to settle. Every tween |
| `--ease-in-out` | cubic in-out (`ease` in chat/glide.ts) | Only for scroll glides and the setup screen's fade-out over the app, which start from rest |
| `SPRING.glide` | `{ type: 'spring', bounce: 0, visualDuration: 0.18 }` | Highlights that follow the pointer or keys |
| `SPRING.base` | `{ type: 'spring', bounce: 0, visualDuration: 0.22 }` | Default spring; selection, the tab underline |
| `SPRING.layout` | `{ type: 'spring', bounce: 0, visualDuration: 0.32 }` | Layout: reordering, folds, rows leaving |
| `HINT_DELAY_MS` | 600 ms | The first tooltip's wait (main.tsx), long enough that passing over things shows nothing. Never applied twice in a row |
| `COPIED_MS` | 1500 ms | How long "Copied" and "Saved" states hold |
| Rise | 6 px | The furthest anything travels as it arrives (`MOTION.rise`). Arrivals never scale |
| `REORDER_TRAVEL` | 120 px | The furthest a row slides into a list's new order ([19]); further, it slides in that far and fades in (motion-tokens.ts) |

Today: `--fast`, `--base`, `--ease`, `--hover-in` (0) and `--hover-out` (150) exist in styles.css; `TRANSITION`
(a 220 ms ease-out tween), `MOTION` and `GLIDE_MS` in controls.tsx; the three named springs (`SPRING.glide`, `.base`,
`.layout`) and `EASE_OUT` in motion-tokens.ts. `--instant`, `--quick` and `--slow` are **new names** for the first PR
that needs them.

**Never:** bounce or overshoot, a loop for decoration, scale on arrival (things grow from nowhere), a duration over
`--slow` for anything the user triggered, or motion that delays input (typing, clicking, scrolling always act at
once; motion only follows).

## The rules behind every entry

1. **Motion follows, it never leads.** The state changes at once; the animation only shows where it went. A click
   is never ignored because something is mid-animation.
2. **Things glide only once they're already showing.** The first highlight, tooltip or selection appears in place.
   Only the move from one item to the next glides. Sliding in from nowhere looks like lag.
3. **Nothing shifts under the pointer.** Whatever the user is pointing at stays put when something else appears
   (Stop takes Send's slot only after the pointer leaves it, a toast never covers the composer, a fold opens below its header).
4. **One moving thing at a time** in a view. A highlight glides *or* a row rises, not both.
5. **Loops are status, never decoration**, and they're stepped (about 20 frames a second) and pause when the window
   isn't focused ([DESIGN.md → Motion](DESIGN.md#motion)).
6. **Reduced motion means no travel, not no feedback.** Under `prefers-reduced-motion: reduce`, nothing moves or
   resizes, but colours, check marks and counts still change, at once.

## Catalogue

Each entry: what happens, its timing as tokens, how to build it, the reduced-motion fallback, and what to avoid.
**Today** says what the code does now; ✓ means it already matches.

### Pointer and keys

#### [01] Hover glides between items

| | |
|---|---|
| **Where** | Sidebar rows, launchers, extension lists (Notes, Research, Artifacts, Inbox), menus and selects, ⌘O, the Actions list, panel tabs, Settings nav |
| **Behaviour** | One soft wash (`bg-raised/50`) per list. When the pointer moves from one row to the next, the wash slides there and stretches to the new row's height instead of one row switching off and the next on. Entering the list from outside: the wash appears on the row in place (rule 2). Leaving the list: it fades out over `--fast`. The open row keeps its own look (`ROW_SELECTED`) under the wash |
| **Timing** | Move: `SPRING.glide`. Appear: `--instant`. Leave: `--fast` fade |
| **How** | One absolutely placed element per list, not one per row. On `pointerenter` of a row, read `event.currentTarget.offsetTop` and `offsetHeight` and set them as the wash's target; `m.div` animates `y` and `height`. The list's `pointerleave` clears it. A `skipGlide` flag, set when the wash was hidden, makes the next move jump (`transition={{ duration: 0 }}`). This is the Actions list's highlight (actions-list.tsx), made into one shared `HoverGlide` |
| **Rows moving under it** | When rows above fold away or in with the pointer still (a space archived), the wash stays on its row, moving with it at once. A `ResizeObserver` on the list's parts says so after layout, only while a row is lit |
| **Reduced motion** | The wash jumps to the new row; no fade |
| **Avoid** | `layoutId` per row for this (layout projection on every row of a long list costs frames); a wash that lags a fast sweep by more than one row; gliding across a list's gap or group heading (the wash hides there and reappears in place) |
| **Today** | ✓ `HoverGlide` (hover-glide.tsx): the sidebar's spaces and groups, New space, its launcher and tab rows, Settings nav (pointer); ⌘O, ⌘P, the Actions list and every `Select` (pointer and keys, `follow`). Rows in those lists use `GLIDE_ROW` and `ROW_GLIDE` instead of a `hover:` wash. Every menu on `menu.tsx` (`Menu`, `ContextMenu`, and each ⋯'s Actions list) too, the sidebar's, tabs' and extensions' included. Extension lists still light per row |

```tsx
// One wash per list. No effects: the target is set in the pointer handler, so it moves the frame the pointer does.
function HoverGlide({ children }: { children: ReactNode }) {
  const [box, setBox] = useState<{ top: number; height: number; jump: boolean }>()
  const onOver = (e: PointerEvent<HTMLElement>) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')
    if (row) setBox((was) => ({ top: row.offsetTop, height: row.offsetHeight, jump: !was }))
  }
  return (
    <div className="relative" onPointerOver={onOver} onPointerLeave={() => setBox(undefined)}>
      <AnimatePresence>
        {box && (
          <m.div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 rounded bg-raised/50"
            initial={{ y: box.top, height: box.height, opacity: 1 }}
            animate={{ y: box.top, height: box.height }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
            transition={box.jump ? { duration: 0 } : SPRING.glide}
          />
        )}
      </AnimatePresence>
      {children}
    </div>
  )
}
```

#### [02] Tooltips glide from one to the next

| | |
|---|---|
| **Behaviour** | The first tooltip waits `HINT_DELAY_MS`. Once one shows, the next opens at once and its box glides from the old box's place and size to its own while its text fades in. A closing tooltip leaves a hidden ghost for 120 ms so moving between two buttons never blinks. A click or key closes with no ghost |
| **Timing** | Glide 150 ms (`GLIDE_MS`, `--ease`); ghost holds 120 ms, fades 100 ms |
| **How** | `Hint` in controls.tsx, Radix's skip delay plus a Web Animations glide |
| **Reduced motion** | Tooltips swap at once |
| **Avoid** | A native `title=` anywhere (it has its own delay and can't glide); re-applying the delay inside a toolbar |
| **Today** | ✓ |

#### [03] Press and release

| | |
|---|---|
| **Behaviour** | Main buttons (`press`): lift 1 px with a hard line under them on hover, like a key; drop back and shrink to 98% while held; spring back on release. Icon buttons and rows don't lift; they darken one step while held (`active:bg-hover`) |
| **Timing** | Hover lift `--base`; press `--fast`; release `--base` |
| **How** | The `press` utility; `active:` classes for rows and icon buttons |
| **Reduced motion** | No lift or scale; the colour still changes |
| **Avoid** | Scale on rows (text shimmers when scaled); press effects on disabled controls; a press that waits for the release to show anything |
| **Today** | ✓ main buttons; ghost and icon `Button`s darken while held (`PRESS_SMALL`, controls.tsx); cards clicked whole lift 1 px on hover and settle while pressed (`CARD_LIFT`). Rows in a gliding list (`data-glide-row`) take the ink wash over the list's while held, at once, unless their ⋯ is the one pressed (one rule in styles.css); rows still lighting per row have no held state |

#### [04] Selection moves

| | |
|---|---|
| **Behaviour** | When the open item changes (the open chat in the sidebar, the open item in a popup list, the open panel tab), its marker slides to the new item: the 2 px accent edge on rows, the accent underline on tabs, the thumb in a segmented control. The row's raised fill changes at once; only the accent marker travels, so the eye follows one thin line |
| **Timing** | `SPRING.base` |
| **How** | The marker is one `m.span` with a shared `layoutId` per list (`layoutId="open-row-sidebar"`), drawn inside the open row only. Lists are short and the marker is one element, so `layoutId` is fine here (unlike [01]). Wrap each list in its own `LayoutGroup id` so two lists never trade markers |
| **Reduced motion** | The marker jumps |
| **Avoid** | Sliding across a scroll (if the new item is off screen, the marker jumps); sliding when the change came from somewhere else (switching spaces from ⌘O jumps, because the user wasn't looking at the sidebar) |
| **Today** | ✓ The tab underline: one line per tab row that slides (`HoverGlide` with `follow` and `shape`, `SPRING.base`; the app loads Motion's `domAnimation`, which has no `layoutId`, so markers measure the open item instead). The row edge (`ROW_SELECTED`'s inset shadow) still switches in place |

#### [05] Keyboard focus moves

| | |
|---|---|
| **Behaviour** | In a list driven by ↑↓ (⌘O, Actions, menus, popup lists), the highlight is the same element as [01] and glides the same way, so keys and pointer look alike. The focus ring itself (2 px accent outline) **never animates**: it is where focus is, instantly, so keyboard users never wait to see it |
| **Timing** | Highlight `SPRING.glide`; ring `--instant` |
| **How** | The list's `onKeyDown` sets the highlight target from the next row's box (as actions-list.tsx does), then `scrollIntoView({ block: 'nearest' })` |
| **Reduced motion** | The highlight jumps |
| **Avoid** | Animating `outline`; a highlight that lags behind held-down arrow keys (if a new target arrives mid-glide, the spring retargets from where it is; never queue) |
| **Today** | ✓ ⌘O, ⌘P, the Actions list and `Select` (`HoverGlide follow`) |

#### [06] Toggles

| | |
|---|---|
| **Behaviour** | The thumb slides across and the track fills with the accent while the knob turns `--on-accent` ([DESIGN.md → Switches](DESIGN.md#switches)); held, the knob stretches toward where it will go. Only the switch toggles; clicking the row opens its options ([PATTERNS.md → Toggle rows](PATTERNS.md#toggle-rows)). A switch whose change takes a moment (installing, signing in) holds the thumb mid-way, faint, until the change lands, then finishes the slide. One that fails slides back and its row says why |
| **Timing** | Thumb, knob colour and fill `--base`, `--ease` |
| **How** | `Switch` in controls.tsx (Radix): `transition-[translate,width,background-color]` on the thumb, `transition-[background-color]` on the track |
| **Reduced motion** | Thumb jumps; fill changes at once |
| **Avoid** | A spring with overshoot on the thumb; toggling from a click on the row's name |
| **Today** | ✓ slide and fill. No in-between state for slow changes |

### Opening and closing

#### [07] Menus, selects and popovers

| | |
|---|---|
| **Behaviour** | What opens dozens of times a day (⌘O, Actions ⌘K, menus, selects, the model menu, the slash menu) **appears and goes at once**. At most its content fades in over `--quick`, never a rise or scale. Popups opened less often (Research, Notes, Artifacts, Settings, Marketplace) fade in over 120 ms and close at once |
| **Timing** | Frequent: `--instant` (content fade `--quick` at most). Popups: 120 ms fade in, `--instant` out |
| **How** | Frequent surfaces use `MOTION.menu` (fade in, no exit) or nothing; popups and dialogs use `MOTION.popup` (120 ms fade in, no exit, no scale) |
| **Reduced motion** | Already instant |
| **Avoid** | Animating closes (people close to get on with something); a popup that scales from its trigger |
| **Today** | ✓ Menus on `menu.tsx` appear and go at once. Tooltips, ⌘O, ⌘P and the menus not yet moved there (`MOTION.menu`) fade in over `--quick`, with no rise, and close at once. `PopupFrame` (Settings, Marketplace, extension popups), its scrim and the confirm dialog use `MOTION.popup`. Some core dialogs (import, worktrees, a failed late send, attachments) still use `MOTION.pop` |

#### [08] Collapse and expand

| | |
|---|---|
| **Behaviour** | A fold's height springs open; its content fades in once there's room; its chevron turns 90°. Closing is the same, reversed, a little faster. Focus rings inside aren't clipped once open |
| **Timing** | Height `SPRING.layout` (folds over about 8 rows) or `SPRING.base`; content fade 120 ms; chevron `--fast` |
| **How** | `MOTION.collapse` in `AnimatePresence initial={false}`, as chat/parts.tsx does. "Collapse all / Expand all" animates only the folds on screen; the rest change at once |
| **Reduced motion** | Opens and closes at once |
| **Avoid** | Animating a fold the user didn't touch (restoring a remembered fold state is instant); folds of hundreds of rows animating height (over 600 px, it opens at once) |
| **Today** | ✓ height and fade (a 220 ms tween). Chevron turns over 120 ms, off the token scale |
| **An Inbox row opening** | Enter or a click opens the row to its card with the same fold (`MOTION.collapse`), the row's chevron turning; opening another row closes this one, both moving at once. A lone card is open from the start, not animated in. Reduce Motion: at once |
| **Opening the Inbox** | It takes the chat's place at once, with no motion, as another chat does: the header stays where it is and only what's under it changes. Leaving it, the chat is as it was left, at the same place |
| **Peeking out of a fold** | A space opened while its sidebar group is folded (from ⌘O, the group's popup, a shortcut, a link or a notice) shows its one row under the folded header while it's the open chat (a subagent with its space above it). Opening another chat folds it away again. It's the same row with the same open-row marker and no extra badge, since the closed chevron already says the rest is folded. The saved fold never changes. The row opens and closes like any fold row (`MOTION.collapse`); with Reduce Motion it appears and goes at once. Unfolding the group keeps it as the same row, now movable. While it peeks it isn't dragged, since its group draws none of the rows it would move among. It stays in the tab order, and the previous and next space keys (⌘↑ / ⌘↓) step from it (`stepSpace` keeps the open space) |

#### [09] Panels and sidebars sliding

| | |
|---|---|
| **Behaviour** | Showing or hiding a sidebar slides it from its edge while the chat's column eases to its new width. Dragging a panel's edge follows the pointer 1:1 with no easing at all |
| **Timing** | Show and hide `SPRING.base`; drag `--instant` |
| **Reduced motion** | Appears and goes at once |
| **Avoid** | Reflowing the transcript every frame of the slide (animate the panel's `x`, then set the column's width once) |

### Feedback

#### [10] Check mark on copy and save

| | |
|---|---|
| **Behaviour** | The copy icon turns into a green check that draws itself, stroke by stroke, then holds and turns back. Save buttons do the same with "Saved". A failure turns red with "Couldn't copy" and no draw |
| **Timing** | Draw 220 ms (`--base`, `--ease`); hold `COPIED_MS`; back to the icon `--fast` crossfade |
| **How** | `m.path` with `initial={{ pathLength: 0 }} animate={{ pathLength: 1 }}`, swapped in by `key`, inside `CopyButton` |
| **Reduced motion** | The check appears whole |
| **Avoid** | A toast for a copy (the button says it); confetti; moving the button |
| **Today** | The icon swaps to a green check at once and the tooltip says Copied |

#### [11] Errors settle into place

| | |
|---|---|
| **Behaviour** | Kothar's errors **settle**, they don't shake: an error line slides down 4 px into place under what failed while the field's border turns red. The one exception is a refused direct action, such as pressing Enter where nothing can be sent: the control gives one small nudge (±3 px, two swings) so the key press visibly landed |
| **Timing** | Settle: rise 4 px with `SPRING.base`; border `--fast`. Nudge: 240 ms total, `--ease` |
| **How** | The error line is `m.div` with `MOTION.rise`, keyed by the message so a new error settles again. The nudge is a keyframe animation started in the key handler (`el.animate(...)`), not state |
| **Reduced motion** | No movement; colour and text still change |
| **Avoid** | Shaking a whole dialog; shaking on validation while typing; red that stays after the field is fixed |
| **Today** | Errors appear in place with no motion. One nudge: Enter in the message box while the window reconnects to Kothar nudges the box, and a quiet muted line under the text says it can't send yet and the message stays (`nudge`, chat/composer.tsx) |

#### [12] Loading and skeletons

| | |
|---|---|
| **Behaviour** | Nothing shows for the first 150 ms (most loads finish before then, and a flash of skeleton looks slower than nothing). After that, a skeleton in the real content's shape: a row's height, a title's width. When content lands it crossfades over the skeleton, and the height doesn't jump. Indeterminate bars only for work with no steps to count |
| **Timing** | Delay 150 ms; skeleton shimmer stepped (`steps()`, ~20 fps); crossfade 120 ms |
| **How** | The skeleton is drawn only once `Date.now() - startedAt > 150` at render (a timer that re-renders once), sized like the row it stands for |
| **Reduced motion** | A still grey shape; no shimmer |
| **Avoid** | Spinners in rows; skeletons for things that load in under 150 ms; smooth endless shimmer (CPU) |
| **Today** | Marketplace skeleton rows blink (stepped ✓). Chat images use `animate-pulse`, which does nothing in this app: styles.css clears Tailwind's built-in animations (`--animate-*: initial`) |

#### [13] Empty states

| | |
|---|---|
| **Behaviour** | The sentence and its one action fade in, after the same 150 ms delay as [12], so an empty state never flashes before content arrives. Clearing the last item collapses its row first, then the empty state fades in where it was |
| **Timing** | Delay 150 ms; fade 120 ms |
| **Reduced motion** | Appears at once |
| **Avoid** | Illustrations, bouncing arrows pointing at buttons, or an empty state that shows while loading |

#### [14] Toasts

| | |
|---|---|
| **Behaviour** | A toast rises 6 px into the corner; others make room with a spring. Hovering one pauses its timer. Dismissing slides it out sideways and the rest close the gap |
| **Timing** | Rise `SPRING.base`; leave `--fast`; on screen 6 s, 10 s if long |
| **Reduced motion** | Appears and goes at once |
| **Avoid** | A toast for something a button already confirmed (copy, save); stacking more than three (older ones merge into "2 more") |
| **Today** | ✓ timer pauses on hover; toasts collapse in and out with `MOTION.collapse` |

### Chat

#### [15] Streaming text

| | |
|---|---|
| **Behaviour** | Replies type out smoothly at a pace that never falls more than 0.4 s behind what has arrived: at least 90 characters a second, faster when a burst comes in. Markdown markers show whole, so a code fence never flashes as backticks. A thin accent caret blinks at the end while it streams. Nothing already drawn moves while it types: the reply comes in with no rise (the typing is its entrance), the caret takes no room in its line (drawn out of the flow), a line that is only a block's mark (`#`, `-`, `1.`, a fence's ticks) waits for its first word, and a code fence shows once it's known to be one line or more, so it takes its shape once (`withoutUndecided`, markdown-blocks.ts) |
| **Timing** | `BASE_CPS` 90, `CATCH_UP_S` 0.4 (smooth.ts); caret blink `steps(2)` at 1 s |
| **How** | One shared reveal loop for every streaming text (smooth.ts) |
| **Reduced motion** | Text shows as it arrives, in chunks; the caret holds still |
| **Avoid** | Typing out text that was already there when the chat opened; a reveal that runs on after the stream ends; anything at the reply's foot that comes and goes as text and steps take turns (the old working dots did, and the foot jumped 21 px each time) |
| **Today** | ✓ measured frame by frame in Chromium: no row shrinks and no word hops back up a line while a reply streams |

#### [16] New messages arrive

| | |
|---|---|
| **Behaviour** | A new item (a tool step, a report, a question) rises 6 px and fades in. Reply text doesn't rise; it types ([15]). Your own message appears in the transcript the moment you press Send, and the composer empties in the same frame. While you're scrolled up, nothing moves you: the ↓ button is the way back down. Sending is the exception: wherever the view was (scrolled up, far back after a bookmark, search or quote, or with such a jump still loading), it goes back down to the latest output, holds your message near the top with its reply growing under it (or follows the bottom, if a reply was already running), and scrolling up yourself still lets go |
| **Timing** | Rise `--base`, `--ease` |
| **How** | `MOTION.rise` on transcript rows, only for rows that arrive while the chat is open (chat.tsx) |
| **Reduced motion** | Appears at once |
| **Avoid** | Animating rows loaded from history or when switching chats; scrolling the user away from what they're reading |
| **Today** | ✓ rise on arrival. The ↓ button glides to the bottom (chat/glide.ts); while it shows, the transcript fades out over its lane (`--base`), so it never sits on text. The message you sent is found by the log entry it comes back as, so a page of older messages loading in before it arrives can't put an older message in its place, and sending drops any held or pending jump |

#### [17] Send and Stop

| | |
|---|---|
| **Behaviour** | Send and Stop share one round slot and, with a mouse, are never shown together. Idle: Send, a round arrow, grey while the box is empty and accent once there's something to send. While a turn runs and the box is empty: Stop, a red square. Typing or attaching turns it into Send (steer or queue, as Enter does; its hint says which and that Esc stops; Stop's says it ends this reply only, and that a waiting message goes next); clearing the box turns it back. **Esc** in the box stops the turn either way, unless a menu, dialog or sheet is open, and not while stopping (force stop takes a click). A **subagent's own view** has no box, so Esc is heard there from the whole window and stops the subagent as its Stop button does, but never when something open, a field or a panel could want the key (`esc-anywhere.ts`, with the box's own guards in `esc-stops.ts`). While stopping, Stop dims and blinks "Stopping…" until the turn ends. **By touch** there's no Esc, so while a turn runs and something is typed Stop sits to Send's left, 12 px clear of it |
| **Timing** | The two faces crossfade with a scale from 60% (`--base`, `--ease`); background and colour `--base`; stopping blink 1.4 s |
| **How** | One `<button>` (`SendOrStop` in composer.tsx) with both icons stacked inside, so focus stays, the slot never changes width and its accessible name always matches what a click does. After a click on Send the slot holds Send, greyed, until the pointer leaves or 1 s passes, so the Stop that follows never takes a second click meant for Send |
| **Reduced motion** | The faces swap at once; no blink, "Stopping…" says it |
| **Avoid** | Stop and Send side by side with a mouse (two round buttons that read as one choice; by touch, losing Stop is worse); a Stop that appears under a pointer that just clicked Send; a smooth endless blink |
| **Today** | ✓ one slot, crossfade, Esc, the hold after Send; the stopping blink is stepped (`steps(28)` over 1.4 s) |

#### [18] Jump to a message

| | |
|---|---|
| **Behaviour** | Jumping to a bookmark, a search hit, a quote or a report scrolls there with an ease-in-out glide (short hops still move, long ones jump to near the target first), centred unless it all shows already, and the row's background glows accent and fades out. A message far back loads its page first, every time it's asked for, and lands centred. Until the glow ends, rows or pictures settling around it don't move it; any scroll of the user's lets go |
| **Timing** | Glide 260 to 420 ms by distance (chat/glide.ts); glow fades 700 ms |
| **Reduced motion** | Jumps there; the glow still shows, then goes at once |
| **Today** | ✓ glide for ↓ and for jumps (`bring` in chat.tsx); the arrival glow (`data-revealed`) |

### Lists and counts

#### [19] Drag to reorder

| | |
|---|---|
| **Behaviour** | Pressing and moving a row lifts it: its shadow grows one step (`shadow-floating`) and it follows the pointer. The other rows slide apart to show where it will land, rather than a line appearing between them. Dropping settles it into the gap. Escape sends it back. Keyboard: ⌥↑ and ⌥↓ move the focused row one place, with the same slide. Any new order that isn't a drag (⌥↑ / ⌥↓ once the core's order lands, a group moved, a move in another window) slides every row from where it was to its new place, at most `REORDER_TRAVEL` (a longer jump slides in that far and fades in), so rows never snap |
| **Timing** | Lift and rows making room 180 ms ease-out; drop settle 200 ms ease-out (direct moves stay under 200 ms); a new order that isn't a drag `SPRING.layout`, its long-jump fade 220 ms |
| **How** | One shared reorder, `reorder.ts`: `useReorderRows` (items, a move, optional `lanes` between groups) gives each row its style, drag handlers, ⌥↑/⌥↓ (and `step` for a move from code), and the words a screen reader hears; `useReorder` wraps it for extension lists keyed by strings. Every vertical list uses it; never write another. Pointer events and CSS `translate` only, no effects. `ReorderSlide` wraps a list whose order can change under the user: a class only for `getSnapshotBeforeUpdate`, which reads the rows' old places just before React moves them; it slides them with the Web Animations API (`translate`, added to the drag's), a row inside a moving row (a group's spaces) only by its own share, and leaves rows mid-drag or settling alone |
| **Reduced motion** | No lift, no slide, no settle; the dragged row still follows the pointer; a new order shows at once |
| **Avoid** | Native HTML drag images (a ghost the app can't style); rows that jump when the pointer crosses half a row; a per-list copy of any of this |
| **Today** | ✓ One look everywhere: spaces and their groups (Pinned and named groups, moving between them), the sidebars' labelled rows (left launchers with the Inbox, the right's tabs as a list) and extension lists such as Bookmarks (by their grip). A press that travels 4 px lifts the row (`scale` 1.02, `shadow-floating`, on `--panel`), it follows the pointer 1:1 and the rows it passes slide aside on `translate` (180 ms, the ease-out); group headers slide with them; dropping lands it and it slides home from where it was let go (200 ms), and a list whose order comes from the core (spaces) holds the rows in place until it arrives, a second at most; a space dropped into another group (or Pinned) is drawn anew there whole and settles in, while its old row leaves at once unseen (the rows that slid already closed its room), so no lifted copy folds away behind it; a space dropped onto a folded group (which draws no rows to settle among) glides up into that group's header over `--base`, fading over its last part, while every row below where it was closes its room on the same beat and the header stays lit until it's there, then the move goes out, so the new order lands on rows already in place; Escape sends it back; near a scrolling list's edge the list scrolls; ⌥↑ / ⌥↓ move it one place and say the new place; no menu has Move up / Move down (a space's right-click has one Move to… for its group, and a sidebar row's has Reset order once the order changed). Spaces used to drag natively with an opening gap; they moved onto the pointer-follow look because native drag can't be styled or cancelled with Escape. ✗ The right sidebar's icon row is horizontal and drags across sidebars, so it keeps `panel-drag.ts`; it shares the announcement words |

#### [20] Count badges tick

| | |
|---|---|
| **Behaviour** | When a count changes, the old number slides out and the new one slides in: up when it grows, down when it shrinks. A badge appearing from zero grows from 60% to full size once; one going to zero fades out. Digits are `tabular-nums` so the badge never jitters |
| **Timing** | Roll `SPRING.glide`, 8 px travel; appear `SPRING.base`; disappear `--fast` |
| **How** | `AnimatePresence mode="popLayout"` around an `m.span` keyed by the value; direction from the previous value kept in a ref and compared during render |
| **Reduced motion** | The number changes at once |
| **Avoid** | Rolling every digit of a big number (only the changed digits move); ticking while the window is unfocused (it catches up on focus, once) |
| **Today** | The Inbox row's count (sidebar-nav.tsx) changes at once; it uses `tabular-nums` ✓ |

#### [21] Rows leaving and undo

| | |
|---|---|
| **Behaviour** | A deleted or dismissed row fades and its height closes, so the rows below slide up rather than jump. Undo brings it back the same way, in its old place |
| **Timing** | Fade `--fast`, then height `SPRING.layout` |
| **Reduced motion** | Gone at once |
| **Avoid** | Animating a list being re-sorted or filtered by typing (search results swap at once; motion there is noise) |

#### [22] Scroll-edge fades

| | |
|---|---|
| **Behaviour** | A list or code block that scrolls fades out at the edge where there's more to see, and only there: no fade at the top when you're at the top. The fade is the hint; no shadows or arrows |
| **Timing** | Shows and hides at once (masks can't be eased cheaply) |
| **How** | `useEdgeFade` with `.edge-fade` (sideways, 32 px) or `.edge-fade-y` (up and down, 24 px) |
| **Reduced motion** | Same; nothing moves |
| **Avoid** | A fade over the last row when it's fully in view; fades on lists that never scroll |
| **Today** | ✓ in code blocks, tables, capped stacks and the ⌘O/⌘P list (6 places). Other popup lists and the sidebar don't fade |

### Status

#### [23] Status dots

| | |
|---|---|
| **Behaviour** | A space's dot changes colour with a crossfade. Running blinks, stepped. When a chat starts waiting for you it gives **one** amber pulse (a ring that widens and fades), then holds still, so a row asking for you is noticed once and not nagged |
| **Timing** | Colour `--base`; the one pulse 600 ms; running blink stepped |
| **Reduced motion** | Colour only |
| **Avoid** | Endless pulsing for waiting (it becomes wallpaper); dots on idle rows |
| **Today** | Running and stopping blink (stepped ✓); an idle row draws no dot, only its empty 7 px slot, so the name never moves, and an idle unread one the plain `--text` dot a folded group uses ✓; colour changes are instant; no pulse for waiting |

#### [24] Working…

| | |
|---|---|
| **Behaviour** | While a chat runs, "Working…" in the composer has a light sweeping across it, amber while it waits for you. Stepped, and paused while the window isn't focused. The transcript's foot says it too, with how long: **Working… 12s**, then `1:05` past a minute (`WorkingRow`, chat/working-row.tsx), the same sweep on its word and the time ticking in tabular figures, so nothing shifts as it counts. It stays for the whole turn, the same element, so nothing at the reply's foot comes and goes |
| **Timing** | 2.4 s sweep, `steps(48)`; the time once a second on the shared clock (`LiveTime`) |
| **Today** | ✓ (`.shimmer`, `WorkingRow`) |

### Kothar's own

These come from the [signature ideas](DESIGN.md#signature-ideas): moments only Kothar has.

#### [25] Keys light up

| | |
|---|---|
| **Behaviour** | When a mouse user does something that has a shortcut, the key cap in its tooltip or Actions row lights in the accent for a moment. The app teaches its keys without a tour |
| **Timing** | Light on `--quick`, hold 600 ms, off `--base` |
| **Avoid** | Doing it for keyboard users (they already know); doing it more than three times for the same action |

#### [26] The theme turns like a page

| | |
|---|---|
| **Behaviour** | Switching light, dark or Glass crossfades the whole window once, instead of every surface snapping one by one |
| **Timing** | `--slow` |
| **How** | `document.startViewTransition` around the theme change, in the click handler |
| **Reduced motion** | Instant |

#### [27] A plan arrives on paper

| | |
|---|---|
| **Behaviour** | When an agent's plan is ready, its card rises 6 px with the hard paper shadow, and the composer's "Plan ready" line appears in the same frame. Approving folds the steps into one line ("Approved · 5 steps") |
| **Timing** | Rise `SPRING.base`; fold `SPRING.layout` |

#### [28] Subagents report in

| | |
|---|---|
| **Behaviour** | When a subagent finishes, its row in the sidebar gives one green tick-draw (as [10]) before its dot goes, and its report folds into the lead's chat as one quiet row |
| **Timing** | Tick 220 ms; fold `SPRING.layout` |

#### [29] Bars fill

| | |
|---|---|
| **Behaviour** | A bar for how full (a usage limit) or how far (an install) fills from the left to its value and springs to each new one. 0% is an empty track; any amount that reads 1% or more shows at least a sliver, so the bar never disagrees with the number beside it. Its colour follows the level, one rule everywhere (`limitLevel`, `LEVEL_TONE` in usage-limits.ts): accent while fine, amber from 80% used (or when the engine warns), red only once reached. The top bar's ring is the exception: it turns red as soon as the session or a weekly limit is close, so it's seen from any chat. With no steps to count, a band slides across instead ([12]) |
| **Timing** | Fill `SPRING.layout`; a bar that stands for time (the setup intro) eases over that time |
| **How** | `Meter` in controls.tsx: `scaleX` to `barFill(value)`, 6 px (`normal`) or 4 px (`small`), on `bg-raised`. Pages get `k-meter` from the kit |
| **Reduced motion** | The fill jumps to its value; the band stays still |
| **Avoid** | Animating `width`; a second bar with its own height, track or timing |
| **Today** | ✓ Settings → Usage, the `/usage` card, extension and Marketplace installs, the setup intro |

#### [30] Renaming in place

| | |
|---|---|
| **Behaviour** | A row's name turns into a field where it stood, as in Finder: the row keeps its place, dot and chevron, nothing around it moves, and no dialog opens. It opens focused with the whole name selected, so typing replaces it. Enter or clicking away saves; Esc puts the name back; an unchanged or empty name saves nothing (an extension row's empty name goes back to its own words). Enter while an input method composes finishes the composition. Focus goes back to the row after |
| **How it starts** | Rename in the row's ⋯ or right-click, or F2 on the focused row. A double-click too where a row's click only selects it (spaces); where a click acts (a group folds, a bookmark jumps) it doesn't, so a double-click never renames after the first click did something. Extension rows also have the pencil over their time. A popup's name heading (an open note or artifact) starts it from Rename in its ⋯ or Actions, F2 on the heading, or a double-click, since clicking a heading does nothing else |
| **Timing** | At once: the name and the field swap in place, with no fade or slide |
| **How** | `NameField` and `renameKeys` in name-field.tsx; one length limit, `NAME_MAX` (200). Extension headings: `heading.rename` and a menu entry's `rename`, through `HeadingRenameContext` |
| **Avoid** | A dialog or a form with a Rename button; a field that shifts the row; a second rename field with its own keys or limits |
| **Today** | ✓ Spaces and groups in the sidebar, Bookmarks, Notes and Artifacts list rows, any extension list with `rename`, the open note's and artifact's name in their popups, any extension heading with `rename`, a paired device in Settings. In a popup, Esc in the field never closes the popup (`escapeClaimed`). ✗ A permission profile's name is a Settings field; a note's one-line description is edited in a small form of its own |

## Audit and backlog

Gaps still open, first found on 2026-12-04; done ones are removed. **Delight** is how much a user would notice (1–3),
**effort** the size of the change (XS under an hour, S a day, M a few days). Ranked by delight per effort; each line
is one small PR.

| # | Gap today | Entry | Delight | Effort |
|---|---|---|---|---|
| 1 | Hover glide: extension lists and dropdown menus still light per row | [01] | 3 | S: `HoverGlide` in extension-view.tsx's lists and the dropdown menus |
| 4 | The open row's accent edge switches in place in the sidebar and popup lists | [04] | 2 | S |
| 5 | Copy and save swap to a check at once; it doesn't draw | [10] | 2 | XS |
| 6 | The Inbox count changes at once | [20] | 2 | S |
| 10 | Chevrons turn over 120 ms, off the token scale | [08] | 1 | XS |
| 11 | Rows outside a gliding list (extension lists) have no held (pressed) state | [03] | 1 | XS |
| 12 | Dragging: groups and a styled drag image (spaces are done) | [19] | 3 | M |
| 13 | Waiting for you has no one-time amber pulse | [23] | 2 | S |
| 14 | Errors appear with no settle, and refused key presses give no sign | [11] | 2 | S |
| 15 | Mouse clicks never teach their keys | [25] | 2 | M |
| 16 | Theme changes snap surface by surface | [26] | 2 | S |
| 17 | Deleted rows vanish and the rows below jump | [21] | 2 | M |
| 18 | Slow switches (installing, signing in) have no in-between state | [06] | 1 | S |
| 19 | Skeletons and empty states show at once, so fast loads flash | [12], [13] | 1 | S |
| 20 | Popup lists and the sidebar don't fade at their scroll edges | [22] | 1 | S |

## Checklist for anything that moves

Add to [PATTERNS.md's checklist](PATTERNS.md#checklist-for-ui-prs) when a PR adds or changes motion:

- [ ] It has an entry here, or the PR adds one.
- [ ] Durations and springs are tokens; no raw `ms`, `duration-*` number or spring numbers at the call site.
- [ ] No bounce, no overshoot, no scale on arrival, nothing over `--slow`.
- [ ] Frequent surfaces (menus, ⌘O, Actions, selects) open and close at once.
- [ ] Highlights and tooltips appear in place first and glide only from one item to the next.
- [ ] Nothing moves under the pointer; input is never delayed by an animation.
- [ ] Reduced motion checked: nothing travels, but colours, check marks and counts still change.
- [ ] Any loop is status, stepped, and pauses while the window is unfocused.
- [ ] No `useEffect`: targets are set in event handlers or during render ([DESIGN.md → Effects](DESIGN.md#effects)).
