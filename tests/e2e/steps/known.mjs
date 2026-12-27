import { When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { rpc } from '../local.mjs';
import { button, roster } from './access.mjs';

When('the owner removes Rahul through REST', async function () {
  await rpc(this.actors.Owner, 'remove_trip_member', { p_trip_id: this.trip, p_user_id: this.actors.Rahul.id });
});

Then('Rahul is absent from payer and split choices', async function () {
  const page = await this.open('Owner');
  await expect(page.getByLabel('Paid by')).toBeVisible();
  expect(await page.locator('select option, .check-option').filter({ hasText: 'Rahul' }).count()).toBe(0);
});

When('Rahul changes his name from the home page', async function () {
  const page = await this.home('Rahul');
  await page.getByLabel('Display name').fill('Ravi');
  const saved = page.waitForResponse(r => r.url().endsWith('/rpc/update_my_display_name') && r.request().method() === 'POST');
  await button(page.locator('.account-compact'), 'Save').click();
  expect((await saved).ok()).toBe(true);
  await expect(page.locator('.account-compact strong')).toHaveText('Ravi');
});

Then('the owner sees the new name in this trip', async function () {
  await expect(roster(await this.open('Owner'))).toContainText('Ravi');
});

When('Rahul records the suggested payment from a fresh ledger', async function () {
  const page = await this.open('Rahul');
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Mark as settled').click();
  await expect(page.getByText('Everyone is settled.')).toBeVisible();
});

Then('both spending columns total {int}', async function (expected) {
  const page = this.actors.Rahul.page;
  const totals = await page.locator('.summary-row').evaluateAll(rows => [1, 2].map(i =>
    rows.reduce((sum, row) => sum + Number(row.children[i].textContent.replace(/[^0-9.]/g, '')), 0)));
  expect(totals).toEqual([expected, expected]);
});

When('Rahul submits an expense without a description', async function () {
  const page = await this.open('Rahul');
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await button(page, 'Save expense').click();
});

Then('the form explains the missing description', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.form-error, [role="alert"], .error-banner')).toContainText(/description/i);
});
