/**
 * Pure, framework-free balance and split calculations shared by both
 * Supabase mode and local demo mode (`lib/localStore.js`). Nothing in
 * this file reads or writes state - every function takes plain data in
 * and returns plain data out, which is what keeps it usable from either
 * data source and easy to unit test in isolation.
 *
 * Paid amounts and shares are accumulated in integer paise and displayed in INR.
 */

/**
 * Spending and settlement transfers use separate integer paise counters.
 * A former participant stays visible while any ledger entry references them,
 * including a zero share or a debt that has already been settled.
 */
export function computeMemberSummary(members, expenses) {
  const totals = new Map();
  function account(id) {
    if (!totals.has(id)) totals.set(id, { paid: 0, share: 0, sent: 0, received: 0 });
    return totals.get(id);
  }

  for (const expense of expenses) {
    account(expense.paid_by)[expense.is_settlement ? 'sent' : 'paid'] += Math.round(expense.amount * 100);
    for (const split of expense.splits) {
      account(split.member_id)[expense.is_settlement ? 'received' : 'share'] += Math.round(split.share_amount * 100);
    }
  }

  return members.filter(m => m.active !== false || totals.has(m.id)).map(member => {
    const { paid, share, sent, received } = account(member.id);
    return {
      ...member, paid: paid / 100, share: share / 100, sent: sent / 100, received: received / 100,
      balance: (paid - share + sent - received) / 100
    };
  });
}

/**
 * Compatibility wrapper for callers of computeBalances.
 * @param {Array<{id: string, name: string}>} members
 * @param {Array<Object>} expenses - Same shape as {@link computeMemberSummary}.
 * @returns {Array<Object>} Same shape as {@link computeMemberSummary}.
 */
export function computeBalances(members, expenses) {
  return computeMemberSummary(members, expenses).map((member) => ({
    ...member,
    balance: Number(member.balance.toFixed(2))
  }));
}

/**
 * Reduces a set of member balances to the minimum number of
 * peer-to-peer transfers that settle the group - the classic
 * debtors-pay-creditors greedy matching (largest debtor paired against
 * largest creditor, repeated until both lists are exhausted). This is
 * not guaranteed to be the global minimum number of transactions in
 * every possible balance configuration, but it is a good, simple
 * approximation and is what every "suggested transfers" list and the
 * `Mark as settled` button in `BalancesPanel.jsx` are built on.
 *
 * `fromId`/`toId` are included specifically so `App.jsx`'s
 * `handleMarkSettled` can record a real settlement expense (see
 * {@link computeMemberSummary}) without having to re-resolve a member
 * name back to an id.
 *
 * @param {Array<{id: string, name: string, balance: number}>} balances - Typically the output of {@link computeMemberSummary}.
 * @returns {Array<{from: string, to: string, fromId: string, toId: string, amount: number}>} One entry per suggested transfer, largest first. Empty array if the group is already settled (all balances within 0.009 of zero).
 */
export function simplifySettlements(balances) {
  const debtors = balances
    .filter((member) => member.balance < -0.009)
    .map((member) => ({ ...member, amount: Math.abs(member.balance) }))
    .sort((a, b) => b.amount - a.amount);

  const creditors = balances
    .filter((member) => member.balance > 0.009)
    .map((member) => ({ ...member, amount: member.balance }))
    .sort((a, b) => b.amount - a.amount);

  const settlements = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const amount = Number(Math.min(debtors[i].amount, creditors[j].amount).toFixed(2));
    settlements.push({
      from: debtors[i].name,
      to: creditors[j].name,
      fromId: debtors[i].id,
      toId: creditors[j].id,
      amount
    });
    debtors[i].amount = Number((debtors[i].amount - amount).toFixed(2));
    creditors[j].amount = Number((creditors[j].amount - amount).toFixed(2));
    if (debtors[i].amount <= 0.009) i += 1;
    if (creditors[j].amount <= 0.009) j += 1;
  }

  return settlements;
}

/** Convert database-compatible monetary amounts to exact integer paise. */
function paise(value) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(value))) return NaN;
  const amount = Number(value);
  return amount <= 9999999999.99 ? Math.round(amount * 100) : NaN;
}

export function buildEqualSplits(memberIds, totalAmount) {
  const total = paise(totalAmount);
  if (!memberIds.length || !total) return [];
  const base = Math.floor(total / memberIds.length);
  const remainder = total % memberIds.length;
  return memberIds.map((member_id, index) => ({
    member_id, share_amount: (base + Number(index < remainder)) / 100
  }));
}

// Validate raw inputs before numeric conversion can turn an empty share into zero.
export function expenseFieldErrors({ description, amount, expenseDate, paidBy, members,
  selectedMemberIds, splitType, manualSplits, editingIsSettlement }) {
  const errors = {};
  if (!description.trim()) errors.description = 'Enter an expense description.';
  const total = paise(amount);
  if (!(total > 0)) errors.amount = 'Enter a positive amount with up to two decimal places.';
  if (!expenseDate) errors.date = 'Choose an expense date.';
  if (!members.some(m => m.id === paidBy)) errors.payer = 'Choose who paid.';
  if (!selectedMemberIds.length) errors.participants = 'Select at least one member to split this expense.';
  if (splitType === 'manual' && !editingIsSettlement && selectedMemberIds.length) {
    let sum = 0;
    for (const id of selectedMemberIds) {
      const share = paise(manualSplits.find(s => s.member_id === id)?.share_amount);
      if (!Number.isFinite(share)) errors['share-' + id] = 'Enter zero or a positive share with up to two decimal places.';
      sum += share;
    }
    if (total > 0 && Number.isFinite(sum) && sum !== total) {
      errors.total = 'Split total must match the expense amount exactly.';
    }
  }
  return errors;
}

export function validateExpense(expense, members) {
  const ids = new Set(members.map(member => member.id));
  const amount = paise(expense.amount);
  if (!(amount > 0)) throw new Error("Enter a positive amount with up to two decimal places.");
  if (!ids.has(expense.paid_by)) throw new Error("The payer must belong to this trip.");
  if (!Array.isArray(expense.splits) || !expense.splits.length) throw new Error("Expense split details are missing.");
  const seen = new Set();
  let total = 0;
  for (const split of expense.splits) {
    const share = paise(split.share_amount);
    if (!ids.has(split.member_id) || seen.has(split.member_id) || !Number.isFinite(share)) {
      throw new Error("Each share needs a distinct trip member and a nonnegative amount in whole paise.");
    }
    seen.add(split.member_id);
    total += share;
  }
  if (total !== amount) throw new Error("Split total must match the expense amount exactly.");
}
