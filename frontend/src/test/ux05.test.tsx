import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminLayout } from '../components/layout/AdminLayout';
import Dashboard from '../pages/Dashboard';
import CommercialRequestsPage from '../pages/Commercial/CommercialRequestsPage';
import { useAppStore } from '../store/useAppStore';
import { client } from '../api/client';

vi.mock('../api/client', () => ({ client: { get: vi.fn(), put: vi.fn() } }));
afterEach(() => { vi.clearAllMocks(); });

function mount(commercial = false) {
  const permissions = ['services.read'];
  useAppStore.setState({
    user: { id: 'qa', permissions, name: 'Synthetic', role: 'admin' } as never,
    activeTenantId: 'qa', activeBranchId: 'main', entitlements: null, isPlatformOperator: commercial,
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const path = commercial ? '/commercial/requests' : '/dashboard';
  render(<QueryClientProvider client={cache}><MemoryRouter initialEntries={[path]}>
    <AdminLayout>{commercial ? <CommercialRequestsPage /> : <Dashboard />}</AdminLayout>
  </MemoryRouter></QueryClientProvider>);
}

it('reuses the notification request, honors hidden widgets and omits unauthorized shortcuts', async () => {
  vi.mocked(client.get).mockImplementation(async url => {
    if (url === '/notifications') return { data: { data: { rows: [{ id: '1', title: 'Local notice' }], unread: 1 } } };
    if (url === '/organization/context') return { data: { data: { permissions: ['services.read'], role: 'admin' } } };
    return { data: { data: { widgets: [
      { key: 'invitations', label: 'Hidden signal', value: '2', path: '/services' },
      { key: 'services', label: 'Available services', value: '5', path: '/services' },
    ], layout: { order: [], hidden: ['invitations'], version: 0 } } } };
  });
  mount();
  await screen.findByRole('heading', { name: 'Available services' });
  expect(await screen.findByText('Local notice')).toBeTruthy();
  expect(client.get).toHaveBeenCalledTimes(3);
  expect(within(screen.getByRole('region', { name: 'Workspace metrics' })).queryByText('Hidden signal')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Attention needed' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Commercial Intake' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Queue' })).toBeNull();
});

it('distinguishes saved fixed and contact pricing from drafts without publishing on edit', async () => {
  vi.mocked(client.get).mockImplementation(async url => {
    if (url === '/notifications') return { data: { data: { rows: [], unread: 0 } } };
    if (url === '/organization/context') return { data: { data: { permissions: ['services.read'], role: 'admin' } } };
    if (url === '/billing/operator/public-pricing') return { data: { data: [
      { name: 'Pilot Core', key: 'pilot_core', offerType: 'plan', available: true, status: 'active',
        pricing: { pricingMode: 'fixed', monthlyPriceMinor: '12345', yearlyPriceMinor: '0', published: false, displayOrder: 1 } },
      { name: 'Tasks', key: 'tasks', offerType: 'add_on', available: true, status: 'active',
        pricing: { pricingMode: 'contact', published: true, displayOrder: 2 } },
    ] } };
    return { data: { data: [], pagination: { total: 0 } } };
  });
  mount(true);
  const summary = (await screen.findByText('Pilot Core', { selector: 'b' })).closest('summary')!;
  expect(summary.textContent).toMatch(/123.45/);
  expect(summary.textContent).toContain('Unpublished');
  expect(summary.textContent).toContain('₹0.00');
  expect(screen.getByText('Tasks', { selector: 'b' }).closest('summary')!.textContent).toContain('Contact');
  fireEvent.click(summary);
  const editor = within(summary.closest('details')!);
  fireEvent.change(editor.getByLabelText('Monthly price ₹'), { target: { value: '125.55' } });
  expect(summary.textContent).toMatch(/123.45/);
  expect(editor.getByText('Saving keeps this offer unpublished.')).toBeTruthy();
  expect((editor.getByRole('button', { name: 'Save pricing' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(editor.getByLabelText('Display order'), { target: { value: '10001' } });
  expect(editor.getByLabelText('Display order').getAttribute('aria-invalid')).toBe('true');
  fireEvent.change(editor.getByLabelText('Display order'), { target: { value: '12' } });
  expect(editor.getByLabelText('Display order').getAttribute('aria-invalid')).toBe('false');
  fireEvent.click(editor.getByRole('checkbox', { name: 'Publish offer' }));
  expect(editor.getByText('Saving publishes this offer in the public catalogue.')).toBeTruthy();
  fireEvent.change(editor.getByLabelText('Annual price ₹'), { target: { value: '0.001' } });
  expect(editor.getByLabelText('Annual price ₹').getAttribute('aria-invalid')).toBe('true');
  expect((editor.getByRole('button', { name: 'Save pricing' }) as HTMLButtonElement).disabled).toBe(true);
  expect(client.put).not.toHaveBeenCalled();
});
