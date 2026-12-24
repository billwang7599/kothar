// What only a touch screen needs, loaded only there (main.tsx, when BY_FINGER) and before its first draw: the finger
// sizes (touch.css), the on-screen keyboard's and safe area's inset (viewport.ts) and when the keyboard stays or goes
// (touch-keyboard.ts), which start as they load. A desktop with a mouse never downloads any of it, so none weighs on
// the window's launch.
import './touch.css'
import './viewport.ts'
import './touch-keyboard.ts'
