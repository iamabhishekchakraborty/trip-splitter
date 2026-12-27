import { When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { button } from './access.mjs';

When('Rahul submits an expense without a description', async function () {
  const page = await this.open('Rahul');
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await button(page, 'Save expense').click();
});

Then('the form explains the missing description', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.form-error, [role="alert"], .error-banner')).toContainText(/description/i);
});
