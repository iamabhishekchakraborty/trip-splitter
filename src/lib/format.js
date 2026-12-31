const amount = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});

export function formatAmount(value) {
  return amount.format(Number(value || 0));
}

// Older settlements store the names from the day of payment. Use the fixed
// participant IDs for generated titles and leave free-form descriptions alone.
export function formatExpenseDescription(expense, memberMap) {
  const description = expense.description || '';
  if (!expense.is_settlement || expense.splits?.length !== 1 ||
      !/^Settlement: .+ paid .+$/u.test(description)) return description;

  const payer = memberMap[expense.paid_by];
  const recipient = memberMap[expense.splits[0].member_id];
  return payer && recipient ? `Settlement: ${payer} paid ${recipient}` : description;
}

// Expense dates are calendar days. Only timestamps follow the viewer's time zone.
const day = { day: '2-digit', month: 'short', year: 'numeric' };
const calendar = new Intl.DateTimeFormat('en-IN', { ...day, timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-IN', {
  ...day, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function formatExpenseDate(value) {
  const date = new Date(value + 'T00:00:00Z');
  return Number.isNaN(date.getTime()) ? 'Unknown date' : calendar.format(date);
}

export function formatDateTime(value) {
  const date = new Date(value);
  return !value || Number.isNaN(date.getTime()) ? 'Unknown time' : clock.format(date);
}

export function localDateStamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

/** Maps the raw `split_type` value (`'equal'` / `'manual'`) to the human-readable label used in exports. */
export function formatSplitType(value) {
  if (value === 'equal') return 'Equal split';
  if (value === 'manual') return 'Manual split';
  return value || '';
}

/** Labels a member's net balance as `'Receives'`, `'Pays'` or `'Settled'`. Uses the same +/-0.009 epsilon as the "already settled" check in `lib/balances.js` so a member who nets to (near) zero is never mislabeled due to floating-point rounding. */
export function formatNetStatus(value) {
  const amount = Number(value || 0);
  if (amount > 0.009) return 'Receives';
  if (amount < -0.009) return 'Pays';
  return 'Settled';
}

export function summaryName(member) {
  return (member.name || 'Unknown') + (member.active === false ? ' (former)' : '');
}
