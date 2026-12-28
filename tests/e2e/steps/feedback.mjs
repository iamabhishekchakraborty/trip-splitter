import { When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { rpc } from '../local.mjs';
import { button } from './access.mjs';

When('Rahul submits an expense without a description', async function () {
  const page = await this.open('Rahul');
  this.writes = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/rpc/save_expense_with_splits')) this.writes++;
  });
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await button(page, 'Save expense').click();
});

Then('the form explains the missing description', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.form-error, [role="alert"], .error-banner')).toContainText(/description/i);
});

Then('correcting the description saves exactly once', async function () {
  const page = this.actors.Rahul.page;
  const description = page.getByLabel('Description');
  await expect(description).toBeFocused();
  await expect(description).toHaveAccessibleDescription(/description/i);
  await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('100');
  await description.fill('   ');
  await button(page, 'Save expense').click();
  await expect(description).toBeFocused();
  expect(this.writes).toBe(0);
  await description.fill('  Lunch  ');
  await button(page, 'Save expense').click();
  await expect(page.locator('.expense-item')).toHaveCount(1);
  await expect(page.locator('.feedback')).toHaveText('Expense saved.');
  expect(this.writes).toBe(1);
  const ledger = await rpc(this.actors.Owner, 'trip_ledger', { p_trip_id: this.trip });
  expect(ledger.expenses.map(e => e.description)).toEqual(['Lunch']);
});

When('Rahul submits several invalid fields', async function () {
  const page = await this.open('Rahul');
  await page.getByLabel('Amount', { exact: true }).fill('0.001');
  await page.getByLabel('Expense date').fill('');
  for (const box of await page.locator('.check-option input').all()) await box.uncheck();
  await button(page, 'Save expense').click();
});

Then('all invalid fields are explained and the first receives focus', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.getByLabel('Description')).toBeFocused();
  await expect(page.getByRole('alert')).toHaveText([/description/i, /positive amount/i, /expense date/i, /at least one member/i]);
  await expect(page.locator('.expense-item')).toHaveCount(0);
});

When('Rahul fixes the fields and submits', async function () {
  const page = this.actors.Rahul.page;
  await page.getByLabel('Description').fill('Lunch');
  await page.getByLabel('Amount', { exact: true }).fill('50');
  await page.getByLabel('Expense date').fill('2026-12-27');
  await page.locator('.check-option input').first().check();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await button(page, 'Save expense').click();
  await expect(page.locator('.expense-item')).toHaveCount(1);
});

Then('a blank edit is rejected until corrected', async function () {
  const page = this.actors.Rahul.page;
  const entry = page.locator('.expense-item');
  await button(entry, 'Edit').click();
  const description = entry.getByLabel('Description');
  await description.fill(' ');
  await button(entry, 'Save changes').click();
  await expect(description).toBeFocused();
  await expect(entry.getByRole('alert')).toContainText(/description/i);
  await expect(entry.getByLabel('Amount', { exact: true })).toHaveValue('50');
  const ledger = await rpc(this.actors.Owner, 'trip_ledger', { p_trip_id: this.trip });
  expect(ledger.expenses.map(e => e.description)).toEqual(['Lunch']);
  await description.fill('Brunch');
  await button(entry, 'Save changes').click();
  await expect(entry).toContainText('Brunch');
  await expect(page.locator('.feedback')).toHaveText('Changes saved.');
});

When('the owner opens the shared trip', async function () {
  await this.open('Owner');
});

When('Priya accepts the displayed invitation through REST', async function () {
  const link = this.actors.Owner.page.locator('input[readonly]');
  expect((await link.inputValue()) === this.url).toBe(true);
  await rpc(await this.actor('Priya'), 'accept_trip_invitation', { p_token: new URL(this.url).searchParams.get('invite') });
});

async function checkHome(page) {
  await page.getByRole('button', { name: /All groups/ }).click();
  await expect(page.locator('.trip-tile')).toBeVisible();
  await expect(page.locator('.feedback, input[readonly]')).toHaveCount(0);
  expect((await page.locator('body').innerText()).includes('?invite=')).toBe(false);
}

Then('returning home clears the owner notice and link', async function () {
  await checkHome(this.actors.Owner.page);
});

Then('the settlement confirmation clears on return to the group list', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.feedback')).toHaveText('Settlement recorded.');
  await checkHome(page);
});
