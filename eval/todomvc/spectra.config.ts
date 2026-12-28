// Wraps Playwright's own TodoMVC config (playwright.config.ts, unchanged) and adds Spectra.
// Output goes to $SPECTRA_RESULTS_DIR (default: spectra-results); a JUnit copy is written
// next to it so the JUnit importer can be compared with the Playwright reporter.
import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

const results = process.env.SPECTRA_RESULTS_DIR ?? 'spectra-results';
// chromium always runs (it is the upstream config's only project). SPECTRA_BROWSERS=chromium,firefox,webkit adds the others.
const extra = (process.env.SPECTRA_BROWSERS ?? 'chromium').split(',').map((b) => b.trim()).filter((b) => b === 'firefox' || b === 'webkit');
const devicesByName = { firefox: devices['Desktop Firefox'], webkit: devices['Desktop Safari'] };

export default defineConfig(base, {
  retries: 1, // lets Spectra detect flaky tests (the upstream config retries twice on CI only)
  workers: 2,
  reporter: [
    ['list'],
    ['spectra-report/playwright', { outputDir: results }],
    ['junit', { outputFile: `${results}/junit.xml` }],
  ],
  outputDir: `${results}/pw-output`,
  projects: extra.map((name) => ({ name, use: { ...devicesByName[name as 'firefox' | 'webkit'] } })),
});
