import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { chromium } from '@playwright/test'
import { createFakeGoogle } from '../fake-google.ts'
import { demo } from '../fixtures/demo.ts'
import { PERF_SHELL_PORT } from '../lib/ports.ts'
import { build, freshState, startPreview } from '../lib/local-server.ts'
import { repoRoot, stopTree } from '../lib/run.ts'
import { signIn } from '../lib/sign-in.ts'
import { median, type Probe } from './types.ts'

const PORT = PERF_SHELL_PORT
const STATE_DIR = '.wrangler/perf'
const SAMPLES = 10

const JS_BUDGET_BYTES = 180_000
const FIRST_LOAD_BUDGET_MS = 1500

/**
 * First load of the shell against a cold local Worker.
 *
 * The size is the JavaScript a first visit to `/` downloads, gzipped. Pages
 * that load on demand do not count until someone opens them. The time runs
 * from the start of navigation until the navigation and the page heading are
 * both on screen, for a signed-in owner with an empty cache every time. It is measured over
 * loopback, so it shows the app's own work and not a real network.
 */
export const shell: Probe = {
  name: 'shell',
  async run() {
    await build()
    await freshState(STATE_DIR, 'demo')
    const google = createFakeGoogle()
    await new Promise<void>((resolve) => google.listen(0, '127.0.0.1', resolve))
    const googleBase = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
    const server = await startPreview({ port: PORT, stateDir: STATE_DIR, googleBase })
    const browser = await chromium.launch()
    const origin = `http://127.0.0.1:${PORT}`
    const scripts = new Set<string>()
    const loads: number[] = []

    try {
      // The session comes from outside the browser, so every sample still starts with an empty cache.
      const owner = demo.people.find((person) => person.role === 'owner')?.email ?? ''
      const [name = '', value = ''] = (await signIn(origin, googleBase, owner)).split('=')
      for (let sample = 0; sample < SAMPLES; sample++) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        await context.addCookies([{ name, value, url: origin }])
        const page = await context.newPage()
        page.on('response', (response) => {
          const url = new URL(response.url())
          if (url.origin === origin && url.pathname.endsWith('.js')) scripts.add(url.pathname)
        })
        const started = performance.now()
        await page.goto(`${origin}/`, { waitUntil: 'commit' })
        await Promise.all([
          page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Today' }).waitFor(),
          page.getByRole('heading', { level: 1, name: 'Today' }).waitFor(),
        ])
        loads.push(performance.now() - started)
        await context.close()
      }
    } finally {
      await browser.close()
      await stopTree(server)
      await new Promise((resolve) => google.close(resolve))
    }

    let gzipped = 0
    for (const pathname of scripts) {
      gzipped += gzipSync(await readFile(path.join(repoRoot, 'dist/client', pathname))).byteLength
    }

    return [
      {
        label: `gzipped JavaScript on first load (${scripts.size} files)`,
        value: gzipped / 1000,
        unit: 'kB',
        budget: JS_BUDGET_BYTES / 1000,
      },
      {
        label: `median first load of ${SAMPLES}, first sample on a cold Worker`,
        value: median(loads),
        unit: 'ms',
        budget: FIRST_LOAD_BUDGET_MS,
        detail: `samples: ${loads.map((ms) => Math.round(ms)).join(', ')}`,
      },
    ]
  },
}
