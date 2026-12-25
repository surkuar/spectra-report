import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { FullConfig, FullResult, Suite, TestCase } from '@playwright/test/reporter';
import SpectraReporter from '../src/playwright.js';
import type { RawRun } from '../src/types.js';
import { testId } from '../src/util.js';

test('Playwright reports source files outside rootDir relative to the repo without changing history IDs', async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'spectra-paths-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const rootDir = path.join(repo, 'build', 'playwright');
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(path.join(repo, '.git'), 'gitdir: elsewhere\n'); // A worktree has a file here.
  const outputDir = path.join(repo, 'results');
  const reporter = new SpectraReporter({ outputDir });
  const makeTest = (file: string) => {
    const location = { file, line: 107, column: 1 };
    return {
      location, title: 'input', titlePath: () => ['', 'web', file, 'input'],
      parent: { project: () => ({ name: 'web' }) }, annotations: [], outcome: () => 'unexpected',
      results: [{
        retry: 0, status: 'failed', duration: 3, errors: [{ message: 'error', location }],
        steps: [], attachments: [], stdout: [], stderr: [],
      }],
    } as unknown as TestCase;
  };
  const tests = [
    makeTest(path.join(repo, 'test', 'playwright', 'input.spec.ts')),
    makeTest(path.join(rootDir, 'local.spec.ts')),
    makeTest(path.join(repo, '..', 'external.spec.ts')),
  ];
  reporter.onBegin({ rootDir } as FullConfig, { allTests: () => tests } as Suite);
  await reporter.onEnd({ duration: 9 } as FullResult);

  const run: RawRun = JSON.parse(fs.readFileSync(path.join(outputDir, 'run.json'), 'utf8'));
  const [mapped, local, external] = run.tests;
  assert.equal(mapped.file, 'test/playwright/input.spec.ts');
  assert.deepEqual(mapped.attempts[0].errors[0].location, { file: mapped.file, line: 107, column: 1 });
  assert.equal(mapped.id, testId('web', '../../test/playwright/input.spec.ts', ['input']));
  assert.equal(local.file, 'local.spec.ts');
  assert.equal(external.file, '../../../external.spec.ts');
});
