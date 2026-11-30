import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { frameLibraries } from './frame-libraries.ts'

// The app's version, for the issue forms the Help menu opens (report-issue.ts).
const { version } = JSON.parse(readFileSync(new URL('../desktop/package.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig({
  define: { __KOTHAR_VERSION__: JSON.stringify(version) },
  plugins: [react(), tailwindcss(), frameLibraries()],
  server: { port: Number(process.env.KOTHAR_UI_PORT ?? 4318), strictPort: true },
})
