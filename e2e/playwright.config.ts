import { defineConfig, devices } from '@playwright/test';

// E2E against a running stack (`make up`, then `make e2e`). Base URL and accounts come from env:
// E2E_BASE_URL (default: the dev stack), E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD. Never hard-code them.
export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  outputDir: '../test-results/e2e',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'https://localhost:8443',
    ignoreHTTPSErrors: true, // dev stack uses a self-signed cert (make certs)
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
