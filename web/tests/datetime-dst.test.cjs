const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadDateTimeModule() {
  const filePath = path.join(__dirname, '..', 'src', 'lib', 'dateTime.ts');
  const source = fs.readFileSync(filePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports, Date, Intl, Number, String, Set, RegExp, Error });
  return mod.exports;
}

const dt = loadDateTimeModule();

test('DST Europe/Paris: preserves exact UTC instant for both fall-back occurrences', () => {
  assert.equal(dt.formatLocalInputValue('2026-10-25T00:30:00Z'), '2026-10-25T02:30:00.000Z'.replace('02:30', '00:30'));
  assert.equal(dt.localInputToUtcIso(dt.formatLocalInputValue('2026-10-25T00:30:00Z')), '2026-10-25T00:30:00.000Z');
  assert.equal(dt.localInputToUtcIso(dt.formatLocalInputValue('2026-10-25T01:30:00Z')), '2026-10-25T01:30:00.000Z');
  // Naive API timestamps are interpreted as UTC
  assert.equal(dt.localInputToUtcIso(dt.formatLocalInputValue('2026-10-25T01:30:00')), '2026-10-25T01:30:00.000Z');
});

test('DST Europe/Paris: detects ambiguous local time and blocks uncontextualized submit', () => {
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== 'Europe/Paris') return;
  const resolved = dt.resolveLocalWallTime({ year: 2026, month: 10, day: 25, hour: 2, minute: 30 });
  assert.equal(resolved.status, 'ambiguous');
  assert.equal(resolved.matches.length, 2);
  assert.equal(resolved.matches[0].toISOString(), '2026-10-25T00:30:00.000Z');
  assert.equal(resolved.matches[1].toISOString(), '2026-10-25T01:30:00.000Z');
  assert.throws(() => dt.localInputToUtcIso('2026-10-25T02:30'), /ambiguë/i);
});

test('DST Europe/Paris: detects nonexistent spring-forward time and blocks silent shift', () => {
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== 'Europe/Paris') return;
  const resolved = dt.resolveLocalWallTime({ year: 2026, month: 3, day: 29, hour: 2, minute: 30 });
  assert.equal(resolved.status, 'nonexistent');
  assert.equal(resolved.matches.length, 0);
  assert.throws(() => dt.localInputToUtcIso('2026-03-29T02:30'), /n’existe pas/i);
});

test('standard summer, winter, offset, and arbitrary minute roundtrips', () => {
  assert.equal(dt.localInputToUtcIso(dt.formatLocalInputValue('2026-12-31T20:30:00Z')), '2026-12-31T20:30:00.000Z');
  assert.equal(dt.localInputToUtcIso(dt.formatLocalInputValue('2026-06-15T18:00:00Z')), '2026-06-15T18:00:00.000Z');
  assert.equal(dt.localInputToUtcIso(dt.formatLocalInputValue('2026-12-31T22:30+02:00')), '2026-12-31T20:30:00.000Z');
  assert.equal(dt.localInputToUtcIso(dt.formatLocalInputValue('2026-12-31T20:30:00')), '2026-12-31T20:30:00.000Z');
  if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'Europe/Paris') {
    assert.equal(dt.localInputToUtcIso('2026-06-15T20:17'), '2026-06-15T18:17:00.000Z');
  }
});

test('beta invitation expiration parses naive, UTC and offset timestamps as the same instant', () => {
  const expected = '2026-10-25T01:30:00.000Z';
  for (const date of ['2026-10-25T01:30:00', '2026-10-25T01:30:00Z', '2026-10-25T02:30:00+01:00']) {
    assert.equal(dt.parseApiDate(date).toISOString(), expected);
  }
  assert.equal(dt.parseApiDate('invalid'), null);
});
