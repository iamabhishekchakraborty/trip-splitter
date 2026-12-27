import { When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { rpc } from '../local.mjs';
import { button } from './access.mjs';

When('Rahul enters a manual split with a missing rupee', async function () {
  const page = await this.open('Rahul');
  await page.getByLabel('Description').fill('Lunch');
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await page.getByLabel('Paid by').selectOption({ label: 'Rahul' });
  await page.getByLabel('Split type').selectOption('manual');
  await page.getByRole('spinbutton', { name: 'Owner' }).fill('70');
  await page.getByRole('spinbutton', { name: 'Rahul' }).fill('29');
  await button(page, 'Save expense').click();
});

Then('the mismatched split is rejected without writing', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.error-banner')).toContainText('Split total must match');
  await expect(page.getByLabel('Description')).toHaveValue('Lunch');
  const ledger = await rpc(this.actors.Owner, 'trip_ledger', { p_trip_id: this.trip });
  expect(ledger.expenses).toHaveLength(0);
});

When('Rahul corrects the split to 70 and 30', async function () {
  const page = this.actors.Rahul.page;
  await page.getByRole('spinbutton', { name: 'Rahul' }).fill('30');
  await button(page, 'Save expense').click();
  await expect(page.locator('.expense-item')).toHaveCount(1);
});

Then('the owner owes Rahul 70', async function () {
  const page = await this.open('Owner');
  await expect(page.locator('.settlement span')).toHaveText(['Owner', 'pays', 'Rahul']);
  await expect(page.locator('.settlement strong')).toHaveText('INR 70.00');
});
