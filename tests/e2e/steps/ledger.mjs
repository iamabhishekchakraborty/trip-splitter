import { When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { visualFiles } from '../visual.mjs';
import { parse } from 'csv-parse/sync';
import { button } from './access.mjs';
import { rpc } from '../local.mjs';

const entry = (page, description) => page.locator('.expense-item').filter({ hasText: description });
const money = amount => 'INR ' + amount.toFixed(2);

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
  for (const row of amounts) expect(table.find(r => r[0] === row[0])).toEqual([...row, '0', 'Settled']);
  expect(table.at(-1)[0]).toBe('Everyone is settled');

  // The current PDF is a raster image. Inspect the rendered source as well as the download.
  await page.evaluate(() => {
    const observer = new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (node.textContent?.includes('Trip settlement report')) {
          window.reportText = node.textContent;
          window.reportRows = Array.from(node.querySelector('table').tBodies[0].rows,
            row => Array.from(row.cells, cell => cell.textContent.trim()));
          observer.disconnect();
        }
      }
    });
    observer.observe(document.body, { childList: true });
  });
  const pdf = await download(page, 'PDF report', prefix + '-report', 'pdf');
  const report = await page.evaluate(() => window.reportText);
  for (const value of [this.name, '16000.00', 'Airport cab', 'Hotel booking', '2000.00', 'Everyone is settled']) {
    expect(report).toContain(value);
  }
  const pdfRows = await page.evaluate(() => window.reportRows);
  for (const [name, ...values] of amounts) {
    expect(pdfRows.find(r => r[0] === name)).toEqual([name, ...values.map(v => 'INR ' + v), 'INR 0.00', 'Settled']);
  }
  expect(report).not.toMatch(/@example\.test|\?invite=/);
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.includes('/Subtype /Image')).toBe(true);
  expect(pdf.subarray(-16).toString()).toContain('%%EOF');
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
