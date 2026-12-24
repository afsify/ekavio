import { expect, test } from '@playwright/test';
import { workspace } from './fixtures';

for (const width of [320, 390, 768, 1440]) for (const mode of ['light', 'dark', 'system']) {
  test(`HR authoritative window ${width}px ${mode}`, async ({ page }) => {
    await workspace(page, { permissions: [], modules: ['hr_plus'] });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.clock.setFixedTime(new Date('2026-12-31T20:00:00Z'));
    await page.addInitScript(mode => localStorage.setItem('ekavio-ui-preferences', JSON.stringify({ mode, primaryColor: '#4F46E5' })), mode);

    const context = {
      timezone: 'Asia/Kolkata', businessDate: '2027-01-01', calendar: null, days: [], templates: [], permissions: [],
      types: [{ id: 'qa-leave', name: 'QA Leave', status: 'active' }],
    };
    let resolveClock!: () => void;
    const delayedClock = new Promise<void>(resolve => { resolveClock = resolve; });
    await page.route('http://127.0.0.1:5009/api/hr/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/hr/context') {
        if (url.searchParams.get('from') === '2026-12-31') await delayedClock;
        return route.fulfill({ json: { data: context } });
      }
      return route.fulfill({ json: { data: { data: [], total: 0, page: 1, limit: 20 } } });
    });
    await page.goto('/hr');
    try {
      await expect(page.getByRole('status')).toHaveText('Loading branch date…');
      await expect(page.getByLabel('Window starts')).toHaveCount(0);
    } finally {
      resolveClock();
    }
    const window = page.getByRole('region', { name: 'Workforce window' });
    const daily = window.getByRole('button', { name: 'Daily view' });
    const weekly = window.getByRole('button', { name: 'Weekly view' });
    await expect(window.getByRole('status')).toHaveText('2027-01-01 to 2027-01-07 · Asia/Kolkata');
    await expect(weekly).toHaveAttribute('aria-pressed', 'true');
    await expect(weekly).toHaveCSS('transition-duration', '0s');
    await daily.press('Enter');
    await expect(window.getByRole('status')).toHaveText('2027-01-01 · Asia/Kolkata');
    await expect(daily).toBeFocused();
    await weekly.press('Space');
    await expect(window.getByRole('status')).toHaveText('2027-01-01 to 2027-01-07 · Asia/Kolkata');
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode === 'system' ? 'dark' : mode);
    if (mode === 'system') {
      await page.emulateMedia({ colorScheme: 'light' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    }
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);

    const opener = page.getByRole('button', { name: 'Request leave', exact: true });
    await opener.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Request Leave', exact: true });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });
}
