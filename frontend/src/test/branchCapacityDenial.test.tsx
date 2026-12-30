import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import toast from 'react-hot-toast';
import OrganizationPage from '../pages/Settings/OrganizationPage';
import { client } from '../api/client';
import { useAppStore } from '../store/useAppStore';

const branch = {
  id: 'synthetic-branch', name: 'Synthetic workspace branch', code: 'synthetic',
  status: 'inactive', timezone: 'Etc/UTC', version: 7, updated_at: '2026-01-01T00:00:00Z',
};
const full = 'Organization active branch capacity exceeded';
const unavailable = 'Organization branch capacity is not available';
const stale = 'Branch changed; reload before saving';

const rejection = (message: string) => Object.assign(new Error(message), {
  isAxiosError: true, response: { status: 409, data: { message } },
});

async function setup() {
  useAppStore.setState({
    activeTenantId: 'synthetic-org', activeBranchId: 'synthetic-main',
    user: { id: 'synthetic-owner', tenantId: 'synthetic-org', role: 'admin', permissions: ['branches.read', 'branches.manage'] },
  });
  vi.spyOn(client, 'get').mockResolvedValue({ data: { data: [branch] } });
  const success = vi.spyOn(toast, 'success').mockImplementation(() => 'synthetic-toast');
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={query}><MemoryRouter><OrganizationPage section="branches" /></MemoryRouter></QueryClientProvider>);
  await screen.findAllByRole('button', { name: 'Edit Synthetic workspace branch' });
  return success;
}

function submit() {
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: /^Review$/ }));
  fireEvent.click(dialog.getByRole('button', { name: /^Save changes$/ }));
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each([full, unavailable])('preserves reactivation intent after %s', async message => {
  const success = await setup();
  const write = vi.spyOn(client, 'patch').mockRejectedValueOnce(rejection(message)).mockRejectedValueOnce(rejection(stale));
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit Synthetic workspace branch' })[0]!);
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Branch name'), { target: { value: 'Edited synthetic branch' } });
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Active branch' }));
  submit();
  const alert = await dialog.findByRole('alert');
  expect(alert.textContent).toContain(message);
  expect(alert.textContent).toContain('Go back to save this branch as inactive');
  expect(alert.textContent).toContain(message === full
    ? 'free an active slot before trying again'
    : 'verify the branch limit before activating it');
  expect(success).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: /^Back$/ }));
  expect((dialog.getByLabelText('Branch name') as HTMLInputElement).value).toBe('Edited synthetic branch');
  expect((dialog.getByRole('checkbox', { name: 'Active branch' }) as HTMLInputElement).checked).toBe(true);
  await waitFor(() => expect(dialog.queryByRole('alert')).toBeNull());
  expect(write).toHaveBeenCalledTimes(1);
  submit();
  expect((await dialog.findByRole('alert')).textContent).toContain(stale);
  const payload = { name: 'Edited synthetic branch', code: branch.code, timezone: branch.timezone, status: 'active', version: 7 };
  expect(write.mock.calls).toEqual([['/branches/synthetic-branch', payload], ['/branches/synthetic-branch', payload]]);
  expect((dialog.getByRole('button', { name: /^Back$/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(success).not.toHaveBeenCalled();
});

it('keeps a denied creation draft editable without false success', async () => {
  const success = await setup();
  const write = vi.spyOn(client, 'post').mockRejectedValueOnce(rejection(full));
  fireEvent.click(screen.getByRole('button', { name: 'Create branch' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Branch name'), { target: { value: 'New synthetic branch' } });
  fireEvent.change(dialog.getByLabelText('Branch code'), { target: { value: 'new-synthetic' } });
  submit();
  expect((await dialog.findByRole('alert')).textContent).toContain(full);
  fireEvent.click(dialog.getByRole('button', { name: /^Back$/ }));
  expect((dialog.getByLabelText('Branch code') as HTMLInputElement).value).toBe('new-synthetic');
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Active branch' }));
  expect(write).toHaveBeenCalledTimes(1);
  expect(success).not.toHaveBeenCalled();
});
