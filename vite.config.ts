import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// BACKROOM_STATE_DIR points the local D1 at another folder, so browser tests
// and perf runs never touch the developer's own data.
const stateDir = process.env.BACKROOM_STATE_DIR

export default defineConfig({
  plugins: [react(), cloudflare(stateDir ? { persistState: { path: stateDir } } : {})],
  build: {
    // The styles rely on light-dark(), @starting-style and nesting. This
    // target is the oldest set of browsers that has all three, so the
    // minifier leaves them as written and only adds vendor prefixes.
    cssTarget: ['chrome123', 'edge123', 'firefox129', 'safari17.5'],
  },
})
