import { readFileSync } from 'node:fs'
import { cloudflare, type WorkerConfig } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { createFakeGoogle } from './scripts/fake-google.ts'
import { copyBindings } from './scripts/lib/copy.ts'
import { DEV_PORT, INSPECTOR_PORT, PORT_OFFSET } from './scripts/lib/ports.ts'

// BACKROOM_STATE_DIR points the local D1 at another folder, so browser tests
// and perf runs never touch the developer's own data.
const stateDir = process.env.BACKROOM_STATE_DIR

/** The address `npm run dev` should find the fake Google server at, when .dev.vars names a local one. */
function localGoogleBase(): URL | null {
  try {
    const line = readFileSync('.dev.vars', 'utf8')
      .split(/\r?\n/)
      .find((candidate) => candidate.startsWith('GOOGLE_API_BASE='))
    const url = new URL(line?.slice('GOOGLE_API_BASE='.length).trim() ?? '')
    return ['127.0.0.1', 'localhost'].includes(url.hostname) ? url : null
  } catch {
    return null
  }
}

/** Starts the fake Google server beside `npm run dev`, so local sign-in needs no second terminal. */
function fakeGoogleInDev(): Plugin {
  return {
    name: 'backroom:fake-google',
    apply: 'serve',
    configureServer(server) {
      const base = localGoogleBase()
      if (!base) return
      const google = createFakeGoogle()
      // Another dev server or `npm run fake-google` may already hold the port, which serves just as well.
      google.on('error', () => {})
      google.listen(Number(base.port), '127.0.0.1')
      server.httpServer?.once('close', () => google.close())
    },
  }
}

// BACKROOM_NAME is the copy the setup and deploy scripts build, with
// BACKROOM_DATABASE and BACKROOM_DATABASE_ID the database they found for it.
// All three are set in the build output only, so wrangler.jsonc keeps the
// default and no business's name is written into the repository.
const copyName = process.env.BACKROOM_NAME

// The plugin's own inspector port is 9229. It is moved only when asked, so the default run is unchanged.
const workerOptions = {
  ...(stateDir ? { persistState: { path: stateDir } } : {}),
  ...(PORT_OFFSET ? { inspectorPort: INSPECTOR_PORT } : {}),
  ...(copyName
    ? {
        config: (worker: WorkerConfig) => {
          worker.name = copyName
          worker.d1_databases = copyBindings(worker.d1_databases, process.env)
        },
      }
    : {}),
}

export default defineConfig({
  plugins: [react(), cloudflare(workerOptions), fakeGoogleInDev()],
  server: { port: DEV_PORT },
  build: {
    // The styles rely on light-dark(), @starting-style and nesting. This
    // target is the oldest set of browsers that has all three, so the
    // minifier leaves them as written and only adds vendor prefixes.
    cssTarget: ['chrome123', 'edge123', 'firefox129', 'safari17.5'],
  },
})
