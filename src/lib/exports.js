import { localDateStamp, summaryName, formatNetStatus, formatSplitType, formatExpenseDescription } from './format.js';

/** Quotes a CSV field per RFC 4180 if it contains a comma, quote or newline; doubles any internal quotes. `null`/`undefined` become an empty string. */
export function escapeCsvValue(value) {
  const raw = value == null ? '' : String(value);
  const formula = typeof value === 'string' && /^(?:\s*[=+@\-\uFF1D\uFF0B\uFF20\uFF0D]|[\t\r\n])/.test(raw);
  const normalized = formula ? "'" + raw : raw;
  if (/[",\r\n]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

/** Turns a trip name into a safe filename fragment (lowercase, `[a-z0-9]` and `-` only, no leading/trailing dashes). Falls back to `'trip'` for an empty or entirely non-alphanumeric name. Shared by all three export functions so filenames stay consistent, e.g. `goa-2026-expenses-2026-06-13.csv`. */
function slugifyFilePart(value) {
  return String(value || 'trip')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'trip';
}

/**
 * Joins `rows` (array of arrays) into CSV text and triggers a browser
 * download via a temporary `Blob` URL - no network request, no
 * server-side file generation. The anchor element and object URL are
 * both discarded immediately after `click()`.
 *
 * @param {string} filename
 * @param {Array<Array<*>>} rows - Each inner array is one CSV row; cells are stringified and escaped by {@link escapeCsvValue}.
 */
function downloadCsvFile(filename, rows) {
  const csvContent = rows
    .map((row) => row.map(value => typeof value === 'number' ? formatCurrency(value) : escapeCsvValue(value)).join(','))
    .join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/** Formats a number as a 2-decimal string (no currency symbol or thousands separator); `null`/`undefined`/`NaN` become `'0.00'`. */
function formatCurrency(value) {
  return Number(value || 0).toFixed(2);
}

/**
 * Downloads one CSV row per entry, including transfers.
 * Each entry includes its splits in a
 * single "Split Details" cell (`"Alice: INR 500.00; Bob: INR 300.00"`),
 * rather than one row per split. A "Type" column marks each row
 * `'Settlement'` or `'Expense'` so the two are distinguishable without
 * parsing the description text. Best for reviewing what made up the
 * trip total, as opposed to {@link downloadSummaryCsv} which is for
 * settling up.
 *
 * @param {{tripName?: string, expenses: Array<Object>, members: Array<{id: string, name: string}>}} params - `expenses` need their `splits` already attached (see `App.jsx`'s expense normalization).
 */
export function downloadExpensesCsv({ tripName, expenses, members }) {
  const memberMap = Object.fromEntries((members || []).map((m) => [m.id, m.name]));
  const stamp = localDateStamp();
  const headers = [
    'Trip Name', 'Type', 'Expense Date', 'Description', 'Total Amount',
    'Paid By', 'Split Method', 'Split Details', 'Logged On', 'Last Updated'
  ];

  const rows = (expenses || []).map((expense) => {
    const splitDetails = (expense.splits || []).length
      ? expense.splits
          .map((s) => `${memberMap[s.member_id] || 'Unknown'}: INR ${formatCurrency(s.share_amount)}`)
          .join('; ')
      : 'No split details';
    return [
      tripName || 'Trip group',
      expense.is_settlement ? 'Settlement' : 'Expense',
      expense.expense_date || '',
      formatExpenseDescription(expense, memberMap),
      formatCurrency(expense.amount),
      memberMap[expense.paid_by] || 'Unknown',
      formatSplitType(expense.split_type),
      splitDetails,
      expense.created_at || '',
      expense.updated_at || ''
    ];
  });

  downloadCsvFile(`${slugifyFilePart(tripName)}-expenses-${stamp}.csv`, [headers, ...rows]);
}

/**
 * Downloads a CSV with three sections: the trip total, one row per
 * member from {@link module:lib/balances.computeMemberSummary} (paid /
 * share / sent / received / net / status), and the suggested transfers from
 * {@link module:lib/balances.simplifySettlements}. If the group is
 * already settled, the transfers section has a single
 * "Everyone is settled" row instead of being empty.
 *
 * @param {{tripName?: string, totalSpent: number, memberSummary: Array<{name: string, paid: number, share: number, sent: number, received: number, balance: number}>, settlements: Array<{from: string, to: string, amount: number}>}} params
 */
export function downloadSummaryCsv({ tripName, totalSpent, memberSummary, settlements }) {
  const stamp = localDateStamp();
  const generatedOn = new Date().toISOString();

  const memberRows = (memberSummary || []).map((m) => ([
    summaryName(m),
    formatCurrency(m.paid),
    formatCurrency(m.share),
    formatCurrency(m.sent),
    formatCurrency(m.received),
    Number(m.balance),
    formatNetStatus(m.balance)
  ]));

  const settlementRows = (settlements || []).length
    ? settlements.map((s) => ([s.from, s.to, formatCurrency(s.amount)]))
    : [['Everyone is settled', '', '']];

  const rows = [
    ['Trip Summary'],
    ['Trip Name', 'Total Spent', 'Generated On'],
    [tripName || 'Trip group', formatCurrency(totalSpent), generatedOn],
    [],
    ['Member Summary'],
    ['Member', 'Expenses paid', 'Expense share', 'Settlements sent', 'Settlements received', 'Net Position', 'Status'],
    ...memberRows,
    [],
    ['Suggested Transfers'],
    ['From', 'To', 'Amount'],
    ...settlementRows
  ];

  downloadCsvFile(`${slugifyFilePart(tripName)}-settlement-summary-${stamp}.csv`, rows);
}

// Keep jsPDF out of the initial bundle. No DOM snapshot or upload is needed.
export async function exportTripReportPdf(data) {
  const { buildTripPdf } = await import('./tripPdf.js');
  const pdf = buildTripPdf(data);
  pdf.save(slugifyFilePart(data.tripName) + '-report-' + localDateStamp() + '.pdf');
}
