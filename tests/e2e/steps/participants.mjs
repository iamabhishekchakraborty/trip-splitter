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

Then('only the owner appears in the summary and member count', async function () {
  const page = this.actors.Owner.page;
  await expect(page.locator('.summary-row')).toHaveCount(1);
  await expect(page.locator('.summary-row')).toContainText('Owner');
  const [trip] = await rpc(this.actors.Owner, 'trip_home_summaries');
  expect(trip.memberCount).toBe(1);
});

When('Rahul owns another trip', async function () {
  this.other = await rpc(this.actors.Rahul, 'create_trip_with_owner', { trip_name: 'Private ' + this.id });
});

Then('the other trip uses the new name too', async function () {
  const ledger = await rpc(this.actors.Rahul, 'trip_ledger', { p_trip_id: this.other.id });
  expect(ledger.members.map(m => m.name)).toEqual(['Ravi']);
});

Then('Rahul still owes 150 as a former member', async function () {
  const page = this.actors.Owner.page;
  await expect(page.locator('.summary-row').filter({ hasText: 'Rahul (former)' }).locator('strong')).toHaveText('INR -150.00');
  await expect(page.locator('.settlement span')).toHaveText(['Rahul', 'pays', 'Owner']);
  await expect(page.locator('.expense-item')).toContainText('Rahul');
});

When('the owner records the outstanding transfer', async function () {
  const page = this.actors.Owner.page;
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Mark as settled').click();
  await expect(page.getByText('Everyone is settled.')).toBeVisible();
  await expect(page.locator('.summary-row').filter({ hasText: 'Rahul (former)' })).toContainText('Sent INR 150.00');
});

When('Rahul rejoins the trip', async function () {
  await this.join('Rahul', 'member');
});

Then('Rahul has one active participant record and the original settled history', async function () {
  const page = await this.open('Rahul');
  await expect(page.getByLabel('Paid by').locator('option')).toHaveCount(2);
  await expect(page.locator('.check-option').filter({ hasText: 'Rahul' })).toHaveCount(1);
  const row = page.locator('.summary-row').filter({ hasText: 'Rahul' });
  await expect(row).not.toContainText('(former)');
  await expect(row).toContainText('Sent INR 150.00');
  await expect(row.locator('strong')).toHaveText('INR 0.00');
  await expect(page.locator('.expense-item')).toHaveCount(2);
});
