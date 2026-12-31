import { formatAmount, formatDateTime, formatExpenseDate, formatExpenseDescription, localDateStamp } from '../src/lib/format.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseFieldErrors, buildEqualSplits, computeMemberSummary, simplifySettlements, validateExpense } from '../src/lib/balances.js';
import { escapeCsvValue } from '../src/lib/exports.js';
import { updateLocalExpense, addLocalExpense, addLocalTrip, loadLocalHomeData, loadLocalTripData } from '../src/lib/localStore.js';

const members = Array.from({ length: 6 }, (_, i) => ({ id: String(i), name: String(i) }));
const ids = members.map(m => m.id);
const expense = { paid_by: ids[0], amount: 0.04, splits: buildEqualSplits(ids, 0.04) };

test('equal splits conserve paise, including expenses smaller than the group size', () => {
  assert.deepEqual(expense.splits.map(s => s.share_amount), [.01, .01, .01, .01, 0, 0]);
  for (let cents = 1; cents <= 10000; cents++) {
    const amount = cents / 100;
    validateExpense({ ...expense, amount, splits: buildEqualSplits(ids, amount) }, members);
  }
});

test('incomplete, foreign, duplicate and imbalanced shares are rejected', () => {
  for (const splits of [[], [{ member_id: 'x', share_amount: .04 }],
    [{ member_id: '0', share_amount: .03 }], [{ member_id: '0', share_amount: -.01 }],
    [{ member_id: '0', share_amount: .035 }], Array(2).fill({ member_id: '0', share_amount: .02 })]) {
    assert.throws(() => validateExpense({ ...expense, splits }, members));
  }
});

test('suggested payments settle every individual balance', () => {
  const payments = simplifySettlements(computeMemberSummary(members, [expense])).map(t => ({
    paid_by: t.fromId, amount: t.amount, is_settlement: true, splits: [{ member_id: t.toId, share_amount: t.amount }]
  }));
  assert.ok(computeMemberSummary(members, [expense, ...payments]).every(m => m.balance === 0));
});

test('generated settlement titles follow participant IDs without rewriting the ledger', () => {
  const description = 'Settlement: Member 123456 paid Member 654321';
  const payment = Object.freeze({ is_settlement: true, description, paid_by: 'a', splits: [{ member_id: 'b' }] });
  const names = { a: 'Asha', b: 'Ravi (2)' };
  assert.equal(formatExpenseDescription(payment, names), 'Settlement: Asha paid Ravi (2)');
  assert.equal(formatExpenseDescription(payment, { a: 'Asha' }), description);
  assert.equal(formatExpenseDescription({ ...payment, splits: [] }, names), description);
  assert.equal(formatExpenseDescription({ ...payment, is_settlement: false }, names), description);
  const note = 'Settlement: cash at checkout';
  assert.equal(formatExpenseDescription({ ...payment, description: note }, names), note);
});

test('CSV preserves numeric negatives, neutralizes formula text, and quotes separators', () => {
  assert.equal(escapeCsvValue(-1.5), '-1.5');
  assert.equal(escapeCsvValue(' =text'), "' =text");
  assert.equal(escapeCsvValue('a,"b"\rc'), '"a,""b""\rc"');
});

test('legacy data survives reads, invalid data and failed writes', () => {
  let raw = JSON.stringify({ members: [{ id: 'a', name: 'A' }], expenses: [] });
  globalThis.localStorage = {
    getItem: () => raw,
    setItem: () => { throw new Error('quota'); }
  };
  assert.equal(loadLocalHomeData().trips[0].id, 'trip-default');
  const original = raw;
  assert.throws(() => addLocalTrip('New'), /quota/);
  assert.equal(raw, original);
  raw = '{';
  assert.throws(loadLocalHomeData, /Back up/);
  assert.equal(raw, '{');
});

test('local payments advance the ledger version and reject stale suggestions', () => {
  let raw = null;
  globalThis.localStorage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  const trip = loadLocalHomeData().trips[0];
  const [payer, recipient] = loadLocalTripData(trip.id).members;
  addLocalExpense(trip.id, { paid_by: recipient.id, amount: 1, splits: [{ member_id: payer.id, share_amount: 1 }] });
  const payment = { paid_by: payer.id, amount: 1, is_settlement: true, expected_version: 1,
    splits: [{ member_id: recipient.id, share_amount: 1 }] };
  addLocalExpense(trip.id, payment);
  assert.throws(() => addLocalExpense(trip.id, payment), /Balances changed/);
  const transfer = loadLocalTripData(trip.id).expenses.find(e => e.is_settlement);
  assert.throws(() => updateLocalExpense(trip.id, transfer.id, { ...payment, is_settlement: false }), /fixed/);
  assert.throws(() => updateLocalExpense(trip.id, transfer.id, {
    ...payment, amount: 1.01, splits: [{ member_id: recipient.id, share_amount: 1.01 }]
  }), /outstanding/);
  updateLocalExpense(trip.id, transfer.id, { ...payment, description: 'Corrected' });
  assert.equal(loadLocalTripData(trip.id).expenses.length, 2);
  assert.equal(loadLocalHomeData().trips[0].totalSpent, 1);
});

test('transfer paise change net independently of expense payments and shares', () => {
  const transfer = { paid_by: '1', amount: .01, is_settlement: true, splits: [{ member_id: '0', share_amount: .01 }] };
  const [creditor, debtor] = computeMemberSummary(members, [expense, transfer]);
  assert.deepEqual(creditor, { ...members[0], paid: .04, share: .01, sent: 0, received: .01, balance: .02 });
  assert.deepEqual(debtor, { ...members[1], paid: 0, share: .01, sent: .01, received: 0, balance: 0 });
});

test('keep guests, active members and historical participants including zero shares', () => {
  const roster = [...members.map(m => ({ ...m, active: false })), { id: 'unused', active: false },
    { id: 'guest', user_id: null }, { id: 'active', active: true }];
  assert.deepEqual(computeMemberSummary(roster, [expense]).map(m => m.id), [...ids, 'guest', 'active']);
  assert.deepEqual(computeMemberSummary(roster, []).map(m => m.id), ['guest', 'active']);
});

const draft = {
  description: 'Tea', amount: '0.30', expenseDate: '2026-12-27', paidBy: '0', members,
  selectedMemberIds: ['0', '1'], splitType: 'manual',
  manualSplits: [{ member_id: '0', share_amount: '0.10' }, { member_id: '1', share_amount: '0.20' }]
};

test('raw expense validation reports every invalid field and rejects stale payers', () => {
  const errors = expenseFieldErrors({ ...draft, description: '  ', amount: '', paidBy: 'gone',
    expenseDate: '', selectedMemberIds: [] });
  assert.deepEqual(Object.keys(errors), ['description', 'amount', 'date', 'payer', 'participants']);
  for (const amount of ['0', '-1', '0.001', '1e2', '10000000000']) {
    assert.ok(expenseFieldErrors({ ...draft, amount }).amount);
  }
});

test('manual splits require explicit shares and compare exact paise', () => {
  assert.deepEqual(expenseFieldErrors(draft), {});
  assert.ok(expenseFieldErrors({ ...draft, amount: '0.31' }).total);
  for (const share of ['', '-1', '0.001', '0']) {
    const errors = expenseFieldErrors({ ...draft, amount: '0.20',
      manualSplits: [{ member_id: '0', share_amount: share }, draft.manualSplits[1]] });
    if (share === '0') assert.deepEqual(errors, {});
    else assert.ok(errors['share-0']);
  }
});

test('INR presentation uses Indian grouping and preserves signed paise', () => {
  assert.equal(formatAmount(1234567.8), '12,34,567.80');
  assert.equal(formatAmount(-1234.05), '-1,234.05');
  assert.equal(formatAmount(0), '0.00');
});

test('calendar days, local filenames and 24-hour timestamps stay distinct', () => {
  assert.equal(formatExpenseDate('2026-12-27'), '27 Dec 2026');
  assert.equal(formatExpenseDate('bad date'), 'Unknown date');
  assert.equal(localDateStamp(new Date(2027, 0, 3, 0, 5)), '2027-01-03');
  assert.equal(formatDateTime(new Date(2027, 0, 3, 18, 5)), '03 Jan 2027, 18:05');
  assert.equal(formatDateTime(null), 'Unknown time');
});
