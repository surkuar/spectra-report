import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importJUnit } from '../src/importers/junit.js';
import { annotateWithHistory, emptyHistory } from '../src/history.js';
import { testId } from '../src/util.js';

function imported(suite: string, file: string, name = 'Synthetic test') {
  return importJUnit(`<testsuites><testsuite name="${suite}"><testcase classname="${file}" name="${name}" time="1"><failure message="Synthetic mismatch"/></testcase></testsuite></testsuites>`).tests[0];
}

test('JUnit test IDs are stable across Windows and POSIX suite path separators', () => {
  const windows = imported(String.raw`cases\example.spec.ts`, String.raw`cases\example.spec.ts`);
  const posix = imported('cases/example.spec.ts', 'cases/example.spec.ts');
  assert.equal(windows.file, 'cases/example.spec.ts');
  assert.deepEqual(windows.titlePath, ['cases/example.spec.ts', 'Synthetic test']);
  assert.deepEqual(windows, posix);
  assert.equal(posix.id, testId(undefined, 'cases/example.spec.ts', ['cases/example.spec.ts', 'Synthetic test']));
});

test('JUnit imports from different platforms share failure history rather than restarting it', () => {
  const before = imported('tests/feature.spec.ts', 'tests/feature.spec.ts');
  const after = imported(String.raw`tests\feature.spec.ts`, String.raw`tests\feature.spec.ts`);
  const history = emptyHistory();
  history.tests[before.id] = [{ runId: 'synthetic-previous', at: '2026-01-01T00:00:00Z', status: 'failed', durationMs: 1000 }];
  annotateWithHistory([after], history);
  assert.equal(after.id, before.id);
  assert.equal(after.isNewFailure, false);
});

test('JUnit preserves non-path suite names and literal backslashes in test titles', () => {
  const backslashTitle = String.raw`label\value`;
  const literal = imported('com.example.SyntheticSuite', 'cases/example.spec.ts', backslashTitle);
  const slashTitle = imported('com.example.SyntheticSuite', 'cases/example.spec.ts', 'label/value');
  assert.equal(literal.title, backslashTitle);
  assert.deepEqual(literal.titlePath, ['com.example.SyntheticSuite', backslashTitle]);
  assert.equal(literal.id, testId(undefined, literal.file, ['com.example.SyntheticSuite', backslashTitle]));
  assert.notEqual(literal.id, slashTitle.id);
  const unnamedSuite = imported('', 'cases/example.spec.ts');
  assert.deepEqual(unnamedSuite.titlePath, ['Synthetic test']);
});

test('JUnit normalizes only the suite path independently of the file attribute', () => {
  const xml = (suite: string) => `<testsuite name="${suite}"><testcase file="cases/source.spec.ts" classname="different.classname" name="Synthetic test"/></testsuite>`;
  const win = importJUnit(xml(String.raw`group\nested\suite.spec.ts`)).tests[0];
  const posix = importJUnit(xml('group/nested/suite.spec.ts')).tests[0];
  assert.equal(win.file, 'cases/source.spec.ts');
  assert.deepEqual(win.titlePath, ['group/nested/suite.spec.ts', 'Synthetic test']);
  assert.deepEqual(win, posix);
  assert.notEqual(win.id, importJUnit(xml('other/suite.spec.ts')).tests[0].id);
});
