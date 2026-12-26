import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEqualSplits, computeMemberSummary, simplifySettlements, validateExpense } from '../src/lib/balances.js';
import { escapeCsvValue } from '../src/lib/exports.js';
import { addLocalExpense, addLocalTrip, loadLocalHomeData, loadLocalTripData } from '../src/lib/localStore.js';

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
  assert.equal(loadLocalTripData(trip.id).expenses.length, 2);
  assert.equal(loadLocalHomeData().trips[0].totalSpent, 1);
});
