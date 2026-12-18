import { test, expect, type Page } from '@playwright/test';
import { visualFixture } from '../e2e-operations-visual/fixtures';
import { workspace } from './fixtures';

const api = 'http://127.0.0.1:5009/api';

async function review(page: Page, label: string) {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Review', exact: true }).click();
  await dialog.getByRole('button', { name: label, exact: true }).click();
}

test('Customer create and edit send one command each even when the form is submitted twice', async ({ page }) => {
  const fixture = await workspace(page);
  const writes: string[] = [];
  page.on('request', request => {
    if (request.url().startsWith(api + '/customers') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/customers');
  await page.getByRole('button', { name: 'Create customer', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Save customer' })).toBeDisabled();
  await dialog.getByLabel('Customer name', { exact: true }).fill('Synthetic customer for daily operations');
  await expect(dialog.getByRole('button', { name: 'Save customer' })).toBeEnabled();
  await dialog.locator('form').evaluate(form => {
    for (let i = 0; i < 2; i++) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Synthetic customer for daily operations' })).toBeVisible();
  expect(writes).toEqual(['POST']);
  await page.getByRole('button', { name: 'Edit Synthetic customer for daily operations' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Customer name', { exact: true }).fill('Updated synthetic customer');
  await dialog.getByRole('button', { name: 'Save customer' }).click();
  await expect(dialog).toHaveCount(0);
  expect(fixture.customers.map(customer => customer.name)).toEqual(['Updated synthetic customer']);
  expect(writes).toEqual(['POST', 'PATCH']);
});

test('Appointment review carries the branch-local time, and check-in resists duplicate clicks', async ({ page }) => {
  const fixture = await visualFixture(page);
  const booked = {
    id: 'ux05c-visit', customerId: fixture.customer.id, serviceId: fixture.service.id,
    customer: fixture.customer, service: fixture.service, version: 1, provider: null,
    startsAt: '2026-10-07T05:30:00.000Z', endsAt: '2026-10-07T06:00:00.000Z', status: 'scheduled',
  };
  let exists = false, commands = 0, checkIns = 0;
  await page.route(url => url.origin + url.pathname === api + '/appointments', async route => {
    if (route.request().method() === 'POST') {
      const input = route.request().postDataJSON();
      expect(input).toMatchObject({ customerId: fixture.customer.id, serviceId: fixture.service.id, localStart: '2026-10-07T11:00:00' });
      expect(input.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);
      commands++;
      exists = true;
      await route.fulfill({ status: 201, json: { data: booked } });
      return;
    }
    await route.fulfill({ json: { data: exists ? [booked] : [], pagination: { total: exists ? 1 : 0, page: 1, limit: 20, totalPages: 1 } } });
  });
  await page.route(api + '/appointments/ux05c-visit/check-in', async route => {
    expect(route.request().postDataJSON()).toEqual({ idempotencyKey: 'check-in:ux05c-visit' });
    checkIns++;
    booked.status = 'checked_in';
    await route.fulfill({ status: 201, json: { data: { tokenNumber: '13' } } });
  });
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/appointments');
  await page.getByRole('button', { name: 'New appointment', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Review' })).toBeDisabled();
  await dialog.getByLabel('Customer', { exact: true }).selectOption(fixture.customer.id);
  await dialog.getByLabel('Branch-available service').selectOption(fixture.service.id);
  await dialog.getByLabel('Local start time').fill('11:00');
  await review(page, 'Create appointment');
  await page.getByRole('button', { name: 'Check in', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm check-in', exact: true }).evaluate(button => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: fixture.customer.name, exact: true }) });
  await expect(card.getByText('Checked in', { exact: true })).toBeVisible();
  expect({ commands, checkIns }).toEqual({ commands: 1, checkIns: 1 });
});

test('Queue retains the reviewed version, blocks a stale retry, then advances after review', async ({ page }) => {
  const fixture = await visualFixture(page);
  const row = {
    id: 'ux05c-token', tokenNumber: '18', version: 1, status: 'waiting',
    customer: fixture.customer, service: fixture.service, provider: null, createdAt: '2026-10-07T05:00:00Z',
  };
  const changes: Array<{ expectedVersion: number; status: string }> = [];
  await page.route(url => url.origin + url.pathname === api + '/queue', route =>
    route.fulfill({ json: { data: row.status === 'completed' ? [] : [row], summary: { active: Number(row.status !== 'completed'), waiting: Number(row.status === 'waiting'), serving: Number(row.status === 'serving') }, pagination: { total: Number(row.status !== 'completed'), page: 1, limit: 20, totalPages: 1 } } }));
  await page.route(api + '/queue/ux05c-token/status', route => {
    changes.push(route.request().postDataJSON());
    row.version++;
    if (changes.length === 1) return route.fulfill({ status: 409, json: { message: 'Token status changed elsewhere' } });
    row.status = changes.at(-1)!.status;
    return route.fulfill({ json: { data: row } });
  });
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/queue');
  await page.getByRole('button', { name: 'Serve customer', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Confirm status', exact: true });
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Token status changed elsewhere');
  await expect(confirm).toBeDisabled();
  await page.getByRole('button', { name: 'Keep current status' }).click();
  await page.getByRole('button', { name: 'Serve customer', exact: true }).click();
  await confirm.click();
  await page.getByRole('button', { name: 'Complete service', exact: true }).click();
  await confirm.click();
  await expect(page.getByRole('heading', { name: 'No active tokens' })).toBeVisible();
  expect(changes).toEqual([
    { expectedVersion: 1, status: 'serving' },
    { expectedVersion: 2, status: 'serving' },
    { expectedVersion: 3, status: 'completed' },
  ]);
});
