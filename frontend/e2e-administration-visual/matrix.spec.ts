import { test, expect, type Page } from '@playwright/test';
import { administrationFixture } from './fixtures';
import { fits } from '../e2e-operations-visual/fixtures';
async function close(page: Page) { await page.getByRole('dialog').getByRole('button', { name: 'Close modal', exact: true }).click(); const discard = page.getByRole('button', { name: 'Discard changes', exact: true }); if (await discard.count()) await discard.click(); }
for (const width of [320,360,390,430,768,1024,1440,1920]) for (const theme of ['light','dark','system']) test(`administration loaded journeys ${width}px ${theme}`, async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.name)); await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' }); const f = await administrationFixture(page);
  await page.addInitScript(mode => localStorage.setItem('ekavio-ui-preferences', JSON.stringify({ mode, primaryColor: '#4F46E5' })), theme);
  const shot = async (name: string) => { await fits(page); await page.screenshot({ path: `test-results/administration-visual/${width}-${theme}-${name}.png` }); };
  const review = async (name: string) => { await page.getByRole('dialog').getByRole('button', { name: 'Review', exact: true }).click(); await shot(name); await close(page); };
  await page.goto('/admin'); await expect(page.getByRole('button', { name: 'Edit business profile' })).toBeVisible(); await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'system' ? 'dark' : theme); await shot('organization');
  if (theme === 'system') { await page.emulateMedia({ colorScheme: 'light' }); await expect(page.locator('html')).toHaveAttribute('data-theme','light'); await page.emulateMedia({ colorScheme: 'dark' }); }
  await page.getByRole('button', { name: 'Edit business profile' }).click(); await shot('profile-form'); await review('profile-review');
  await page.goto('/branches'); await expect(page.getByRole('button', { name: 'Edit Main' })).toBeVisible(); await shot('branches'); await page.getByRole('button', { name: 'Edit Main' }).click(); await shot('branch-form'); await review('branch-review');
  await page.goto('/roles'); await expect(page.getByRole('button', { name: 'Edit '+f.role.name, exact: true })).toBeVisible(); await shot('roles'); await page.getByRole('button', { name: 'Edit '+f.role.name, exact: true }).click();
  const roleDialog = page.getByRole('dialog');
  await expect(roleDialog.getByRole('button', { name: 'Review', exact: true })).toBeDisabled();
  // Review requires a dirty draft. Change only synthetic wording, never authority.
  await roleDialog.getByLabel('Role description', { exact: true }).fill(`${f.role.description} QA review-only description edit.`);
  await expect(roleDialog.getByRole('checkbox', { name: /View customers/ })).toBeChecked();
  await expect(roleDialog.getByRole('button', { name: 'Review', exact: true })).toBeEnabled();
  await review('role-review');
  await page.goto('/staff'); await expect(page.getByRole('button', { name: 'Edit '+f.member.name, exact: true })).toBeVisible(); await shot('staff'); await page.getByRole('button', { name: 'Details', exact: true }).scrollIntoViewIfNeeded(); await shot('staff-records'); await page.getByRole('button', { name: 'Details', exact: true }).click(); await expect(page.getByRole('dialog').getByRole('heading', { name: f.member.name, exact: true })).toBeVisible(); await shot('staff-detail'); await close(page);
  await page.getByRole('button', { name: 'Edit '+f.member.name, exact: true }).click(); await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeEnabled(); await review('staff-review');
  await page.getByRole('button', { name: 'Invite staff', exact: true }).click(); await page.getByLabel('Full name').fill('QA invitation recipient'); await page.getByLabel('Email', { exact: true }).fill('staff-review@example.invalid'); await review('invitation-review');
  await page.goto('/hr'); await expect(page.getByRole('button', { name: 'Approve leave', exact: true })).toBeVisible(); await shot('hr-leave'); await page.getByRole('button', { name: 'Approve leave', exact: true }).scrollIntoViewIfNeeded(); await shot('leave-records'); await page.getByRole('button', { name: 'Approve leave', exact: true }).click(); await review('leave-approval');
  await page.getByRole('button', { name: 'Request leave', exact: true }).click(); await page.getByLabel('Leave type', { exact: true }).selectOption({ label: 'QA whole-day leave' }); await page.getByLabel('Leave starts').fill('2026-12-14'); await page.getByLabel('Leave ends').fill('2026-12-14'); await page.getByLabel('Reason (avoid unnecessary medical information)').fill('QA ordinary sanitized request'); await shot('leave-form'); await page.getByRole('button', { name: 'Review request', exact: true }).click(); await shot('leave-review'); await close(page);
  await page.getByRole('button', { name: 'Shifts', exact: true }).click(); await expect(page.getByRole('button', { name: 'Edit draft shift', exact: true })).toBeVisible(); await shot('shifts'); await page.getByRole('button', { name: 'Edit draft shift', exact: true }).click(); await review('shift-review');
  await page.getByRole('button', { name: 'Work Calendar', exact: true }).click(); await page.getByRole('button', { name: 'Edit working week', exact: true }).click(); await review('calendar-review');
  await page.goto('/reports'); await expect(page.getByText('QA report customer with an extended descriptive name', { exact: true }).filter({ visible: true })).toBeVisible(); await shot('reports'); await page.getByRole('heading', { name: 'Matching report records', exact: true }).scrollIntoViewIfNeeded(); await shot('report-records'); await page.getByRole('button', { name: 'Export CSV', exact: true }).click(); await review('export-review');
  await page.goto('/notifications'); await expect(page.getByRole('heading', { name: 'QA your workspace access changed' })).toBeVisible(); await shot('notifications'); await page.getByRole('button', { name: 'Mark all read', exact: true }).click(); await review('inbox-review');
  await page.goto('/settings?section=notifications'); await expect(page.getByRole('checkbox', { name: 'Organization changes' })).toBeVisible(); await shot('preferences');
  await page.goto('/billing'); await expect(page.getByText('QA independent operations plan', { exact: true }).first()).toBeVisible(); await shot('billing'); await page.getByRole('heading', { name: 'Manual payment history', exact: true }).scrollIntoViewIfNeeded(); await shot('billing-history');
  await page.getByRole('heading', { name: 'Effective modules', exact: true }).scrollIntoViewIfNeeded(); await shot('billing-modules');
  await page.goto('/commercial/requests'); await expect(page.getByRole('button', { name: 'Save pricing', exact: true })).toBeVisible(); await shot('commercial'); await page.getByRole('button', { name: 'Save pricing', exact: true }).click(); await review('pricing-review');
  await page.goto('/commercial/renewals'); await page.getByRole('button', { name: /QA renewal workspace/ }).click(); await expect(page.getByRole('heading', { name: 'Record manual renewal payment' })).toBeVisible(); await page.getByRole('heading', { name: 'Renewal history', exact: true }).scrollIntoViewIfNeeded(); await expect.poll(() => page.locator('.renewal-layout').evaluate(grid => {
    const bounds = grid.getBoundingClientRect();
    return grid.children.length === 2 && [...grid.children].every(child => {
      const rect = child.getBoundingClientRect();
      return rect.left >= bounds.left && rect.right <= bounds.right + 1;
    });
  })).toBe(true); await shot('renewal'); await page.getByLabel('Amount ₹', { exact: true }).fill('123.45'); await page.getByLabel('Paid at', { exact: true }).fill('2026-10-11T10:30'); await page.getByLabel('Paid at', { exact: true }).scrollIntoViewIfNeeded();  await expect.poll(() => page.getByLabel('Paid at', { exact: true }).evaluate(input => input.getBoundingClientRect().width)).toBeGreaterThanOrEqual(220); await shot('renewal-payment-form'); await page.getByRole('button', { name: 'Record payment', exact: true }).click(); await review('payment-review'); expect(errors).toEqual([]);
});
for (const path of ['/branches','/roles','/staff','/hr','/reports','/notifications','/billing']) for (const width of [390,1440]) test(`${path} readonly/error states ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 }); const f = await administrationFixture(page, true); await page.goto(path); await expect(page.getByRole('heading', { level: 1 }).last()).toBeVisible(); await expect(page.getByRole('status').filter({ hasText: /Loading/ })).toHaveCount(0); await fits(page); await page.screenshot({ path: `test-results/administration-visual/${width}-${path.slice(1)}-readonly.png` });
  f.empty(); await page.reload(); if (path === '/branches') await expect(page.getByRole('heading', { name: 'No matching branches.' })).toBeVisible(); if(path==='/roles')await expect(page.getByRole('heading',{name:'No custom roles yet.'})).toBeVisible(); if(path==='/staff')await expect(page.getByRole('heading',{name:'No matching staff.'})).toBeVisible(); if(path==='/hr')await expect(page.getByRole('heading',{name:'No leave requests',exact:true})).toBeVisible(); if(path==='/notifications')await expect(page.getByText("You're all caught up.")).toBeVisible(); if (path === '/reports') await expect(page.getByText('No records matched these filters.')).toBeVisible(); if(path==='/billing'){await expect(page.getByText('No commercial subscription has been assigned.')).toBeVisible();await expect(page.getByText('No manual payment records are available.')).toBeVisible();} await fits(page); await page.screenshot({ path: `test-results/administration-visual/${width}-${path.slice(1)}-empty.png` });
  f.fail(); await page.reload(); await expect(page.getByRole('alert').first()).toBeVisible(); await fits(page); await page.screenshot({ path: `test-results/administration-visual/${width}-${path.slice(1)}-error.png` });
});
test('short phone review focus trap, footer hit tests and discard remain reachable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 430 }); await administrationFixture(page); await page.goto('/branches'); await page.getByRole('button', { name: 'Create branch', exact: true }).click(); await page.getByLabel('Branch name').fill('QA short viewport'); await page.getByLabel('Branch code').fill('qa-short'); await page.getByRole('button', { name: 'Review', exact: true }).click(); await fits(page); await page.screenshot({ path: 'test-results/administration-visual/short-review.png' }); await page.keyboard.press('Escape'); await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeVisible(); await fits(page);
});

for (const width of [390,1440]) test(`reports loading and server denial ${width}px`, async ({page}) => {
  await page.setViewportSize({width,height:900}); await administrationFixture(page);
  let release!:()=>void; const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route('http://127.0.0.1:5009/api/reports',async route=>{await held;await route.fulfill({status:403,json:{message:'Disposable denied report catalogue'}});});
  await page.goto('/reports');
  await expect(page.getByRole('status').filter({hasText:'Loading reports…'})).toBeVisible(); await fits(page);
  await page.screenshot({path:`test-results/administration-visual/${width}-reports-loading.png`});
  release(); await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('QA report customer with an extended descriptive name',{exact:true})).toHaveCount(0); await fits(page);
  await page.screenshot({path:`test-results/administration-visual/${width}-reports-denied.png`});
});
