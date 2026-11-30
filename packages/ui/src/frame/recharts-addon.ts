// Recharts for React artifacts, loaded when a component imports it (FRAME_ADDONS).
import * as Recharts from 'recharts'
import { defineAddon } from './addons.ts'

defineAddon('recharts', Recharts)
