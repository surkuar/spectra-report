// Local wrapper (not committed upstream): Starlight's own e2e config plus the Spectra reporter.
import base from './playwright.config';
export default {
  ...base,
  retries: 1,
  reporter: [['list'], [process.env.SPECTRA_REPORTER!, { outputDir: process.env.SPECTRA_RESULTS_DIR, runName: 'Starlight e2e (Chrome)' }]],
};
