const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');
const base = join(__dirname, '..');
const load = file => {
  const mod = { exports: {} };
  new Function('module', 'exports', ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(mod, mod.exports);
  return mod.exports;
};
const { parseExpenseAmount, canRecordExpenses } = load(join(base, 'src/lib/barathon/expenses.ts'));
test('validates currency input without silently rounding or truncating', () => {
  for (const [input, amount] of [['1,25', 1.25], ['0.01', 0.01], ['100', 100], [' 12,5 ', 12.5]]) assert.equal(parseExpenseAmount(input), amount);
  for (const input of ['0', '-1', 'Infinity', '1e3', '1.001', '1x', '100000000', '', '1,2.3']) assert.equal(parseExpenseAmount(input), null);
  assert.deepEqual(['started', 'completed', 'stopped', 'planned', 'failed'].map(canRecordExpenses), [true,true,true,false,false]);
});
test('settlements preserve the mobile algorithm, including fractional and cent balances', () => {
  const web = load(join(base, 'src/lib/barathon/debt.ts'));
  const mobile = load(join(base, '../mobile/src/features/barathon_recap/utils/debt.utils.ts'));
  for (const values of [[20.01,-20.01], [6.67,-3.34,-3.34], [0.01,-0.01], [3.04,1.01,-4.05], [0,0]]) {
    const balances = values.map((balance, index) => ({ user_id: index + 1, username: `Participant ${index+1}`, balance }));
    assert.deepEqual(web.calculateSimplifiedDebts(balances), mobile.calculateSimplifiedDebts(balances));
  }
});
