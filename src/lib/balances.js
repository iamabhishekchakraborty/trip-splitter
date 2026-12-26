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
 * Computes how much each member paid, how much they owe (their share),
 * and their net balance across a set of expenses.
 *
 * Settlement rows (`expense.is_settlement === true`) are **not** filtered
 * out here - they are ordinary expenses as far as this function is
 * concerned, which is exactly what makes "Mark as settled" work: a
 * settlement is a real expense where the debtor pays the creditor's
 * share in full, so including it nets their balance back towards zero
 * using the same math as any other expense. Callers that need a
 * spending total that excludes settlements (for example "Total spent"
 * on the group header) must filter `expenses` before calling this.
 *
 * A member who does not appear as a payer or in any split still gets a
 * `{ paid: 0, share: 0, balance: 0 }` entry, so the result always has
 * one row per member in `members`, in the same order.
 *
 * @param {Array<{id: string, name: string}>} members - Group members. Only `id` is read; other member fields (e.g. `name`) are passed through onto the result.
 * @param {Array<{paid_by: string, amount: number, is_settlement?: boolean, splits: Array<{member_id: string, share_amount: number}>}>} expenses - Expenses with their splits already attached (see `splits` normalization in `App.jsx`).
 * @returns {Array<Object>} One entry per input member, each the original member object plus `paid`, `share` and `balance` (all numbers rounded to 2 decimals). `balance = paid - share`; positive means the member is owed money, negative means they owe money.
 */
export function computeMemberSummary(members, expenses) {
  const summaryMap = Object.fromEntries(
    members.map((member) => [member.id, { paid: 0, share: 0 }])
  );

  expenses.forEach((expense) => {
    const amount = Number(expense.amount || 0);
    if (!summaryMap[expense.paid_by]) {
      summaryMap[expense.paid_by] = { paid: 0, share: 0 };
    }
    summaryMap[expense.paid_by].paid += Math.round(amount * 100);

    expense.splits.forEach((split) => {
      const shareAmount = Number(split.share_amount || 0);
      if (!summaryMap[split.member_id]) {
        summaryMap[split.member_id] = { paid: 0, share: 0 };
      }
      summaryMap[split.member_id].share += Math.round(shareAmount * 100);
    });
  });

  return members.map((member) => {
    const summary = summaryMap[member.id] || { paid: 0, share: 0 };
    const paid = summary.paid / 100;
    const share = summary.share / 100;

    return {
      ...member,
      paid,
      share,
      balance: Number((paid - share).toFixed(2))
    };
  });
}

/**
 * Convenience wrapper around {@link computeMemberSummary} that re-rounds
 * `balance` to 2 decimals.
 *
 * `computeMemberSummary` already returns a rounded `balance`, which makes
 * this function's extra rounding step a no-op in practice - and as of
 * this writing it is not called anywhere in the app (`App.jsx` calls
 * `computeMemberSummary` directly and derives its own `balances` value
 * from the result). It is kept here as a small, self-contained
 * convenience function in case a caller wants the summary and balances
 * in one call; remove it if it is still unused next time this file is
 * revisited.
 *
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
