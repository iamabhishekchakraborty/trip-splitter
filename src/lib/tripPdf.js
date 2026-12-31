import { jsPDF } from 'jspdf';
import { formatAmount, formatDateTime, formatExpenseDate, formatExpenseDescription, formatNetStatus, formatSplitType, summaryName } from './format.js';

const teal = '#01696f';
const ink = '#222b30';
const muted = '#526169';
const money = value => 'INR ' + formatAmount(value);

// Built-in Helvetica covers Western names. Use the browser's shaping and
// fallback fonts for other scripts, keeping the rest of the PDF searchable.
function drawLine(pdf, text, x, y, size, color, bold, available) {
  if (/^[\x20-\x7e\xa0-\xff]*$/.test(text)) {
    pdf.setTextColor(color).text(text, x, y);
    return;
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = (bold ? 'bold ' : '') + size * 3 + 'px sans-serif';
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 6;
  canvas.height = Math.ceil(size * 4.5);
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.fillText(text, 2, size * 3.3);
  pdf.addImage(canvas, 'PNG', x, y - size * 1.1,
    Math.min(canvas.width / 3, available), canvas.height / 3);
}

export function buildTripPdf({ tripName, totalSpent, memberSummary, settlements, expenses, members }) {
  const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true, putOnlyUsedFonts: true });
  const names = Object.fromEntries(members.map(m => [m.id, m.name]));
  const left = 40;
  const right = pdf.internal.pageSize.width - left;
  const bottom = pdf.internal.pageSize.height - 58;
  const width = right - left;
  const generated = formatDateTime(new Date());
  let y;
  let section = '';
  let needsHeading = false;

  function font(size, bold = false) {
    pdf.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size);
  }

  function heading(title) {
    font(11, true);
    pdf.setFillColor('#e5f2f1').roundedRect(left, y, width, 24, 4, 4, 'F');
    pdf.setTextColor(teal).text(title, left + 9, y + 16);
    y += 33;
  }

  function startPage(continued = false) {
    if (y !== undefined) pdf.addPage();
    font(10, true);
    pdf.setTextColor(teal).text('TRIP SPLITTER', left, 36);
    font(9);
    pdf.setTextColor(muted).text('Settlement report   /   ' + generated, right, 36, { align: 'right' });
    pdf.setDrawColor(teal).setLineWidth(1.2).line(left, 46, right, 46);
    y = 60;
    if (continued && section) heading(section + ' (continued)');
  }

  function begin(title) {
    section = title;
    needsHeading = true;
  }

  // Lay out each entry before drawing it. Move whole entries to the next
  // page whenever possible. Oversized entries continue at line boundaries.
  function block(parts) {
    const lines = [];
    for (const { text, size = 10, bold = false, color = ink, amount } of parts) {
      font(size, bold);
      const available = width - (amount ? pdf.getTextWidth(amount) + 20 : 0);
      const clean = String(text).replace(/\s+/g, ' ').trim();
      const wrapped = pdf.splitTextToSize(clean, available - 4);
      wrapped.forEach((line, i) => lines.push({
        line, size, bold, color, available, amount: i === 0 ? amount : null, height: size + 6
      }));
    }
    const height = lines.reduce((sum, row) => sum + row.height, 16);
    // Reserve a heading and its first entry together, including wrapped names.
    if (needsHeading) {
      if (y + 33 + height > bottom) startPage();
      heading(section);
      needsHeading = false;
    } else if (y + height > bottom && section) {
      startPage(true);
    }
    for (const row of lines) {
      if (y + row.height > bottom) startPage(true);
      font(row.size, row.bold);
      drawLine(pdf, row.line, left + 2, y + row.size, row.size, row.color, row.bold, row.available);
      if (row.amount) pdf.setTextColor(ink).text(row.amount, right, y + row.size, { align: 'right' });
      y += row.height;
    }
    pdf.setDrawColor('#d5dedf').setLineWidth(0.5).line(left, y + 3, right, y + 3);
    y += 16;
  }

  startPage();
  block([
    { text: tripName || 'Trip group', size: 20, bold: true },
    { text: 'Total spent', amount: money(totalSpent), size: 14, bold: true, color: teal }
  ]);
  begin('Member summary');
  for (const m of memberSummary) {
    block([
      { text: summaryName(m), bold: true, size: 11, amount: formatNetStatus(m.balance) + '   ' + money(Math.abs(m.balance)) },
      { text: 'Expenses paid   ' + money(m.paid), amount: 'Share   ' + money(m.share) },
      { text: 'Sent   ' + money(m.sent), amount: 'Received   ' + money(m.received), color: muted }
    ]);
  }
  begin('Suggested transfers');
  if (!settlements.length) block([{ text: 'Everyone is settled.', color: teal, bold: true }]);
  for (const item of settlements) {
    block([{ text: item.from + ' pays ' + item.to, amount: money(item.amount), bold: true }]);
  }

  begin('Expense history');
  if (!expenses.length) block([{ text: 'No expenses recorded.' }]);
  for (const e of expenses) {
    const updated = e.updated_at && e.updated_at !== e.created_at ? '   /   Updated ' + formatDateTime(e.updated_at) : '';
    block([
      { text: formatExpenseDescription(e, names), amount: money(e.amount), size: 11, bold: true },
      { text: formatExpenseDate(e.expense_date) + '   /   ' + (e.is_settlement ? 'Settlement' : formatSplitType(e.split_type)), color: teal },
      { text: 'Paid by ' + (names[e.paid_by] || 'Unknown') },
      ...e.splits.map(s => ({ text: (e.is_settlement ? 'Received by ' : 'Share for ') + (names[s.member_id] || 'Unknown'), amount: money(s.share_amount) })),
      { text: 'Logged ' + formatDateTime(e.created_at) + updated, size: 8, color: muted }
    ]);
  }

  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page);
    font(9);
    pdf.setTextColor(muted).text('Amounts in INR', left, bottom + 30);
    pdf.text('Page ' + page + ' of ' + pages, right, bottom + 30, { align: 'right' });
  }
  return pdf;
}
