import { createContext } from 'react'
import type { Market } from './market-rows.ts'

/** What's known of the Marketplace, for an extension's sidebar tab (tab-update.tsx); undefined while it's off. */
export const MarketContext = createContext<Market | undefined>(undefined)
