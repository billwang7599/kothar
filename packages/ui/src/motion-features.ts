// Motion's animation engine for `m` elements (domAnimation: animate, exit, hover, tap, focus, in view), kept out of the
// launch file: main.tsx fetches it before the first frame and hands it to LazyMotion already loaded, exactly as a
// static import would, so every animation is the same as before. Only the file it arrives in differs.
import { domAnimation } from 'motion/react'

export default domAnimation
