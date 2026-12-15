import { defineConfig, devices } from '@playwright/test'
import { E2E_APP_PORT, FAKE_GOOGLE_PORT } from './scripts/lib/ports.ts'

export const APP_URL = `http://127.0.0.1:${E2E_APP_PORT}`
export const FAKE_GOOGLE_URL = `http://127.0.0.1:${FAKE_GOOGLE_PORT}`

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  // Every test shares one local database, so they run one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // Saves under a loaded machine have taken longer than the default 5 seconds to land.
  expect: { timeout: 15_000 },
  use: {
    baseURL: APP_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'laptop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'phone',
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
  // The servers always start fresh. A reused server would carry an old database into the run.
  webServer: [
    {
      name: 'fake-google',
      command: `node scripts/fake-google.ts --port ${FAKE_GOOGLE_PORT}`,
      url: `${FAKE_GOOGLE_URL}/_state`,
      reuseExistingServer: false,
      stdout: 'pipe',
    },
    {
      name: 'app',
      command: `node scripts/e2e-server.ts --port ${E2E_APP_PORT}`,
      url: `${APP_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
      // On Windows the server's children outlive a plain kill, so it gets a signal it can pass on.
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
  ],
})
