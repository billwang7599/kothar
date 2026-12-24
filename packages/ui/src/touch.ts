// What only a touch screen needs, loaded only there (main.tsx, when BY_FINGER) and before its first draw: the finger
// sizes (touch.css) and the on-screen keyboard's and safe area's inset (viewport.ts, which starts as it loads). A
// desktop with a mouse never downloads either, so neither weighs on the window's launch.
import './touch.css'
import './viewport.ts'
