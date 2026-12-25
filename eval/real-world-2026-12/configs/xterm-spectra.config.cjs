// Wrapper config: runs xterm.js's own core Playwright suite unchanged,
// in the system Chrome, with the Spectra reporter added.
const path = require('path');
const base = require('./xterm.js/out-esbuild-test/playwright/playwright.config.js').default;
const SPECTRA = process.env.SPECTRA_REPORTER;
module.exports = {
  ...base,
  testDir: path.resolve(__dirname, 'xterm.js/out-esbuild-test/playwright'),
  retries: 1,
  projects: base.projects
    .filter((p) => p.name === 'Chromium')
    .map((p) => ({ ...p, use: { ...p.use, launchOptions: { executablePath: '/usr/bin/google-chrome' } } })),
  webServer: { ...base.webServer, cwd: path.resolve(__dirname, 'xterm.js') },
  reporter: [['list'], [SPECTRA, { outputDir: process.env.SPECTRA_RESULTS_DIR, runName: 'xterm.js core integration (Chromium)' }]],
};
