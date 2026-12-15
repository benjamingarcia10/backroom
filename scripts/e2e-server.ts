/**
 * Playwright starts this before the browser tests. It rebuilds the test
 * database from nothing, loads the demo fixture, builds the app and serves
 * it, so a test run never depends on what an earlier run left behind.
 */
import { build, freshState, startPreview } from './lib/local-server.ts'
import { E2E_APP_PORT } from './lib/ports.ts'
import { flag, stopTree } from './lib/run.ts'

const port = Number(flag('port') ?? E2E_APP_PORT)
const stateDir = flag('state-dir') ?? '.wrangler/e2e'

await freshState(stateDir, 'demo')
await build('e2e')
const server = await startPreview({ port, stateDir })
console.log(`Backroom test server is listening on http://127.0.0.1:${port}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void stopTree(server).then(() => process.exit(0)))
}
server.once('exit', (code) => process.exit(code ?? 1))
