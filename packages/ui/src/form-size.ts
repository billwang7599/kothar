import { createContext } from 'react'

/** How big the buttons of an extension's form are: small, but full size where the form is the page's one thing to do. */
export const FormSize = createContext<'small' | 'normal'>('small')
