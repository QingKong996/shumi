import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

const chromePaths = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
]
const hasSystemChrome =
  process.platform === 'win32' && chromePaths.some((candidate) => existsSync(candidate))

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: {
    timeout: 10_000
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:3411',
    trace: 'on-first-retry',
    ...(process.env.PW_CHANNEL
      ? { channel: process.env.PW_CHANNEL }
      : hasSystemChrome
        ? { channel: 'chrome' }
        : {})
  },
  webServer: {
    command: 'npx tsx tests/e2e/test-server.ts',
    url: 'http://127.0.0.1:3411/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000
  }
})
