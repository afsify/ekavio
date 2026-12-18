import { expect, test } from '@playwright/test';
import { workspace } from './fixtures';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce', colorScheme: 'dark' });
for (const width of [320, 390, 768, 1440]) for (const mode of ['light', 'dark', 'system'] as const) {
  test(`UX05 workspace / ${width} / ${mode}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
      ? route.fallback() : route.abort());
    const state = await workspace(page, { operator: true });
    state.session.user.name = 'Maya';
    state.session.memberships[0]!.orgName = 'Ananta Studio';
    state.session.memberships[0]!.branches[0]!.name = 'Kochi';
    ['First consultation', 'Follow-up visit', 'Movement assessment', 'Rehabilitation session', 'Posture review', 'Group session'].forEach((name, i) =>
      state.services.push({ id: 'service-' + i, name, active: i !== 4, durationMinutes: [45,30,60,45,30,90][i],
        description: ['Intake and care planning', 'Review the current plan', 'Guided mobility evaluation', 'Individual exercise coaching', 'Workstation and posture advice', 'Small group mobility coaching'][i] }));
    const api = 'http://127.0.0.1:5009/api';
    await page.route(api + '/analytics/dashboard**', route => route.fulfill({ json: { data: {
      widgets: [
        { key: 'queue', label: 'Active queue', value: '2', description: 'Tokens in this branch', path: '/queue' },
        { key: 'appointments', label: 'Appointments today', value: '5', description: 'Scheduled for today', path: '/appointments' },
        { key: 'services', label: 'Available services', value: '5', description: 'Available in this branch', path: '/services' },
        { key: 'inventory', label: 'Low-stock items', value: '3', description: 'At or below reorder level', path: '/inventory' },
      ], layout: { order: [], hidden: [], version: 0 }, timezone: 'Asia/Kolkata', businessDate: '2026-12-17',
    } } }));
    const offers = ['Pilot Core','Tasks','Inventory','Attendance','Customer Dues','CRM','Purchasing','HR Plus'];
    await page.route(api + '/billing/operator/public-pricing', route => route.fulfill({ json: { data: offers.map((name,i) =>
      ({ name, key: i ? 'addon-' + i : 'pilot_core', offerType: i ? 'add_on' : 'plan', pricing: null, status: 'active', available: true })) } }));
    await page.addInitScript(theme => localStorage.setItem('ekavio-ui-preferences', JSON.stringify({ mode: theme, primaryColor: '#4F46E5' })), mode);
    const calls: string[] = [];
    page.on('request', request => { if (request.url().startsWith(api + '/')) calls.push(new URL(request.url()).pathname); });
    for (const [path, ready] of [['/dashboard', 'Active queue'], ['/services', 'First consultation'], ['/commercial/requests', 'Pilot Core']] as const) {
      calls.length = 0;
      await page.goto(path);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
      if (path === '/commercial/requests') {
        const summary = main.locator('.offer-index summary').filter({ hasText: ready });
        if (await page.locator('.ux-shell').count()) {
          await expect(summary).toBeVisible();
          await summary.focus();
          await page.keyboard.press('Enter');
        }
        await expect(main.getByRole('heading', { name: ready, exact: true })).toBeVisible();
      } else await expect(main.getByRole('heading', { name: ready, exact: true })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode === 'system' ? 'dark' : mode);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(calls.filter(p => p === '/api/notifications').length).toBeLessThanOrEqual(1);
      await page.screenshot({ path: info.outputPath(path.slice(1).replace('/', '-') + '.png'), animations: 'disabled' });
      console.log({ width, mode, path, apiCalls: calls.length, elapsedToCapture: Math.round(await page.evaluate(() => performance.now())) });
    }
  });
}
