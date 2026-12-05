import { defineConfig, devices } from '@playwright/test';

// E2E against a running stack (`make up`, then `make e2e`). Base URL and accounts come from env:
// E2E_BASE_URL (default: the dev stack), E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD. Never hard-code them.
// Global setup creates the other role users and a simulator source; teardown removes them.
const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost:8443';
const local = ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname);

export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1, // one shared stack and DB: tests run one after another
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: '../playwright-report', open: 'never' }]]
    : [['list']],
  outputDir: '../test-results/e2e',
  use: {
    baseURL,
    ignoreHTTPSErrors: local, // self-signed dev cert (make certs) only on this machine
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
