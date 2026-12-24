// What only a touch screen needs, loaded only there (main.tsx, when BY_FINGER) and before its first draw: the finger
// sizes (touch.css), the on-screen keyboard's and safe area's inset (viewport.ts) with what keeps layers over the window
// inside it (keyboard.css), when the keyboard stays or goes (touch-keyboard.ts), and swiping between the chat and the
// sidebars (swipe.ts); each starts as it loads. A desktop with a mouse never downloads any of it, so
// none weighs on the window's launch.
import './touch.css'
import './keyboard.css'
import './viewport.ts'
import './touch-keyboard.ts'
import './swipe.ts'
