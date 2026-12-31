import { When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { visualFiles } from '../visual.mjs';
import { parse } from 'csv-parse/sync';
import { button } from './access.mjs';
import { rpc } from '../local.mjs';

const entry = (page, description) => page.locator('.expense-item').filter({ hasText: description });
const money = amount => 'INR ' + amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

When('{word} records {string} for {int}', async function (name, description, amount) {
  const page = await this.open(name);
  await page.getByLabel('Description').fill(description);
  await page.getByLabel('Amount', { exact: true }).fill(String(amount));
  await page.getByLabel('Paid by').selectOption({ label: name });
  await expect(page.locator('.check-option input:checked')).toHaveCount(2);
  await button(page, 'Save expense').click();
  await expect(entry(page, description)).toContainText(money(amount));
});

Then('only the owner can manage both entries', async function () {
  const page = await this.open('Rahul');
  const owner = this.actors.Owner.page;
  for (const action of ['Edit', 'Delete']) {
    await expect(button(owner, action)).toHaveCount(2);
    await expect(entry(page, 'Hotel booking')).toHaveCount(1);
    await expect(button(entry(page, 'Hotel booking'), action)).toHaveCount(0);
    await expect(button(entry(page, 'Airport cab'), action)).toBeEnabled();
  }
});

When('Rahul changes the cab amount to {int}', async function (amount) {
  const cab = entry(this.actors.Rahul.page, 'Airport cab');
  await button(cab, 'Edit').click();
  await cab.getByLabel('Amount', { exact: true }).fill(String(amount));
  await button(cab, 'Save changes').click();
  await expect(cab).toContainText(money(amount));
});

Then('Rahul owes the owner {int} and trip spending is {int}', async function (amount, total) {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.expense-item')).toHaveCount(2);
  await expect(page.locator('.total-box strong')).toHaveText(money(total));
  await expect(page.locator('.settlement span')).toHaveText(['Rahul', 'pays', 'Owner']);
  await expect(page.locator('.settlement strong')).toHaveText(money(amount));
});

When('Rahul records the settlement', async function () {
  const page = this.actors.Rahul.page;
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Mark as settled').click();
  await expect(page.getByText('Settlement recorded.')).toBeVisible();
});

Then('both accounts see zero balances and {int} in spending', async function (total) {
  for (const page of [this.actors.Rahul.page, await this.open('Owner')]) {
    await expect(page.locator('.total-box strong')).toHaveText(money(total));
    await expect(page.locator('.summary-row strong')).toHaveText([money(0), money(0)]);
    await expect(page.locator('.settlement-item')).toHaveCount(1);
    await expect(page.getByText('Everyone is settled.')).toBeVisible();
  }
});

async function download(page, label, prefix, extension) {
  const event = page.waitForEvent('download', { timeout: 25000 });
  const [file] = await Promise.all([event, button(page, label).click()]);
  expect(file.suggestedFilename()).toMatch(new RegExp('^' + prefix + '-[0-9]{4}-[0-9]{2}-[0-9]{2}[.]' + extension + '$'));
  return readFile(await file.path());
}

Then('the three downloads agree on the trip, payments and settlement', async function () {
  const page = this.actors.Owner.page;
  const prefix = 'goa-' + this.id;
  const details = await download(page, 'Expense CSV', prefix + '-expenses', 'csv');
  const summary = await download(page, 'Settlement CSV', prefix + '-settlement-summary', 'csv');
  for (const csv of [details, summary]) expect(csv.toString()).not.toMatch(/@example\.test|\?invite=/);
  const rows = parse(details, { columns: true });
  expect(rows).toHaveLength(3);
  expect(rows.every(r => r['Trip Name'] === this.name)).toBe(true);
  expect(rows.map(r => [r.Type, r['Paid By'], r['Total Amount']])).toEqual(expect.arrayContaining([
    ['Expense', 'Owner', '10000.00'], ['Expense', 'Rahul', '6000.00'], ['Settlement', 'Rahul', '2000.00']
  ]));
  const table = parse(summary, { relax_column_count: true, skip_empty_lines: true });
  expect(table[2].slice(0, 2)).toEqual([this.name, '16000.00']);
  const amounts = [
    ['Owner', '10000.00', '8000.00', '0.00', '2000.00'],
    ['Rahul', '6000.00', '8000.00', '2000.00', '0.00']
  ];
  expect(table.find(r => r[0] === 'Member')).toEqual([
    'Member', 'Expenses paid', 'Expense share', 'Settlements sent', 'Settlements received', 'Net Position', 'Status'
  ]);
  for (const row of amounts) expect(table.find(r => r[0] === row[0])).toEqual([...row, '0.00', 'Settled']);
  expect(table.at(-1)[0]).toBe('Everyone is settled');

  expect(table[2][2]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  const pdf = await download(page, 'PDF report', prefix + '-report', 'pdf');
  const pages = await readReport(pdf);
  expect(pages).toHaveLength(1);
  expect(pdf.length).toBeLessThan(100000);
  this.log('Downloaded PDF size in bytes ' + pdf.length);
  const [report] = pages;
  for (const value of [this.name, 'Total spent INR 16,000.00', 'Airport cab', 'Hotel booking', 'Settlement', 'Everyone is settled']) {
    expect(report).toContain(value);
  }
  for (const [name, paid, share, sent, received] of amounts) {
    expect(report).toContain(name + ' Settled INR 0.00 Expenses paid ' + money(+paid) + ' Share ' + money(+share)
      + ' Sent ' + money(+sent) + ' Received ' + money(+received));
  }
  expect(pdf.includes('/Subtype /Image')).toBe(false);
  await this.attach(pdf, 'application/pdf');
});

When('the payer and recipient both change their display names', async function () {
  await rpc(this.actors.Rahul, 'update_my_display_name', { p_display_name: 'Raj' });
  await rpc(this.actors.Owner, 'update_my_display_name', { p_display_name: 'Priya' });
});

Then('the history and downloads show the current names for the saved settlement', async function () {
  const page = await this.open('Owner');
  const payment = page.locator('.settlement-item');
  const title = 'Settlement: Raj paid Priya';
  await expect(payment.locator('strong').first()).toHaveText('💸 ' + title);
  await expect(page.locator('.summary-row strong')).toHaveText([money(0), money(0)]);
  await button(payment, 'Edit').click();
  await expect(payment.getByLabel('Description')).toHaveValue(title);
  await payment.getByLabel('Expense date').fill('2026-12-01');
  await button(payment, 'Save changes').click();
  await expect(payment.getByText('Expense date 01 Dec 2026')).toBeVisible();

  const prefix = 'goa-' + this.id;
  const csv = await download(page, 'Expense CSV', prefix + '-expenses', 'csv');
  const rows = parse(csv, { columns: true });
  expect(rows.find(row => row.Type === 'Settlement').Description).toBe(title);
  const pdf = await download(page, 'PDF report', prefix + '-report', 'pdf');
  expect((await readReport(pdf)).join(' ')).toContain(title);
  await this.attach(pdf, 'application/pdf');

  const ledger = await rpc(this.actors.Owner, 'trip_ledger', { p_trip_id: this.trip });
  expect(ledger.expenses.find(e => e.is_settlement).description).toBe('Settlement: Rahul paid Owner');
});

When('Rahul deletes {string}', async function (description) {
  const page = this.actors.Rahul.page;
  page.once('dialog', dialog => dialog.accept());
  await button(entry(page, description), 'Delete').click();
});

Then('the trip has no expenses or outstanding balances', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.total-box strong')).toHaveText(money(0));
  await expect(page.getByText('Everyone is settled.')).toBeVisible();
  const ledger = await rpc(this.actors.Owner, 'trip_ledger', { p_trip_id: this.trip });
  expect(ledger.expenses).toHaveLength(0);
});

When('Rahul opens the ledger at {int} pixels wide', async function (width) {
  const page = await this.open('Rahul');
  await page.setViewportSize({ width, height: 844 });
});

Then('primary actions are visible without horizontal page scrolling', async function () {
  const page = this.actors.Rahul.page;
  for (const label of ['Save expense', 'PDF report', 'Sign out']) {
    const control = button(page, label);
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Normalize only after asserting the live layout. Each scenario has a random address and trip.
  await page.evaluate(() => {
    document.querySelector('.account-compact .muted').textContent = 'rahul@example.test';
    document.querySelector('.group-header h2').textContent = 'Goa visual test';
    document.querySelector('input[type=date]').value = '2026-12-27';
  });
  const files = visualFiles(page.viewportSize().width);
  const actual = await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
  await writeFile(files.actual, actual);
  await this.attach(actual, 'image/png');
  const expected = await readFile(files.baseline).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!expected) return this.log('Layout checked. No approved local baseline for this platform.');
  if (!actual.equals(expected)) {
    await this.attach(expected, 'image/png');
    throw Error('Visual change detected. Compare the current and approved images in the report.');
  }
});

async function readReport(pdf) {
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.subarray(-16).toString()).toContain('%%EOF');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(pdf), useSystemFonts: true });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { items } = await page.getTextContent();
      const text = items.map(item => item.str).join(' ').replace(/\s+/g, ' ');
      expect(text).toContain('Page ' + i + ' of ' + doc.numPages);
      expect(text).not.toMatch(/@example\.test|\?invite=/);
      expect(items.filter(item => item.str.trim()).every(item =>
        item.transform[4] >= 30 && item.transform[4] + item.width < page.view[2] - 28 &&
        item.transform[5] >= 24 && item.transform[5] < page.view[3] - 20)).toBe(true);
      pages.push(text);
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

When('the owner logs twelve three-way payments with a long participant name', async function () {
  const { Owner, Priya } = this.actors;
  await rpc(Priya, 'update_my_display_name', { p_display_name: 'Priya' + 'x'.repeat(54) + ' \u092a\u094d\u0930\u093f\u092f\u093e' });
  const { members } = await rpc(Owner, 'trip_ledger', { p_trip_id: this.trip });
  expect(members).toHaveLength(3);
  for (let i = 1; i <= 12; i++) {
    await rpc(Owner, 'save_expense_with_splits', {
      p_trip_id: this.trip, p_description: 'Payment #' + String(i).padStart(2, '0') + ' Airport shuttle',
      p_amount: 12345, p_paid_by: members.find(m => m.user_id === Owner.id).id,
      p_expense_date: '2026-12-27', p_split_type: 'equal',
      p_splits: members.map(m => ({ member_id: m.id, share_amount: 4115 }))
    });
  }
});

Then('a phone and desktop show the ledger without overflowing', async function () {
  const page = await this.open('Priya');
  await expect(page.locator('.total-box strong')).toHaveText('INR 1,48,140.00');
  await expect(page.locator('.expense-item')).toHaveCount(12);
  await expect(page.locator('.expense-item').first()).toContainText('27 Dec 2026');
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const overflow = await page.locator('.summary-row > *, .chip, .export-actions button').evaluateAll(nodes =>
      nodes.filter(n => n.scrollWidth > n.clientWidth + 1 && n.clientWidth).map(n => n.tagName));
    expect(overflow).toEqual([]);
    const chip = page.locator('.members-panel .chip').filter({ hasText: 'Owner' });
    expect((await chip.boundingBox()).height).toBeLessThan(55);
  }
});

Then('the downloaded PDF includes each payment exactly once across pages', async function () {
  const pdf = await download(this.actors.Priya.page, 'PDF report', 'goa-' + this.id + '-report', 'pdf');
  const pages = await readReport(pdf);
  expect(pages.length).toBeGreaterThan(1);
  // Browser-rendered fallback for the Devanagari part of the long display name.
  expect(pdf.includes('/Subtype /Image')).toBe(true);
  expect(pages[0]).toContain('Total spent INR 1,48,140.00');
  expect(pages[0]).toContain('Rahul pays Owner INR 49,380.00');
  for (const page of pages.slice(1)) expect(page).toContain('Expense history (continued)');
  const text = pages.join(' ');
  for (let i = 1; i <= 12; i++) {
    const title = 'Payment #' + String(i).padStart(2, '0') + ' Airport shuttle';
    expect(text.split(title)).toHaveLength(2);
    expect(text).toContain(title + ' INR 12,345.00 27 Dec 2026 / Equal split Paid by Owner');
  }
  expect(text.match(/Share for Rahul INR 4,115.00/g)).toHaveLength(12);
  await this.attach(pdf, 'application/pdf');
});
