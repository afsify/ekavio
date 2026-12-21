import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { MemoryRouter, Link } from 'react-router-dom';
import ServicesPage from '../pages/Services/ServicesPage';
import { client } from '../api/client';
import { useAppStore } from '../store/useAppStore';
vi.mock('../api/client', () => ({ client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn() } }));
const service = { id: 'qa-service', name: 'QA existing', description: null, durationMinutes: 30, active: true };
beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ user: { id: crypto.randomUUID(), permissions: ['services.read', 'services.manage'] } as never, activeTenantId: 'qa-org', activeBranchId: 'qa-branch', entitlements: null, isPlatformOperator: false });
  vi.mocked(client.get).mockImplementation(async url => ({ data: url.includes('/schema') ? { data: { entity: 'service', version: 0, builtins: [{ key: 'name', required: true }, { key: 'durationMinutes', required: true }, { key: 'description' }, { key: 'active' }], definitions: [], sections: [] } } : url.includes('/values/') ? { data: {} } : { data: [service], pagination: { totalPages: 1 } } }) as never);
  vi.mocked(client.post).mockResolvedValue({ data: service }); vi.mocked(client.patch).mockResolvedValue({ data: service });
});
function mount() { return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><MemoryRouter><Link to="/dashboard">Leave Services</Link><ServicesPage /></MemoryRouter></QueryClientProvider>); }
async function create() { mount(); fireEvent.click(screen.getByRole('button', { name: 'Create service' })); await screen.findByLabelText('Service name'); fireEvent.change(screen.getByLabelText('Service name'), { target: { value: 'QA new service' } }); }
function review() { fireEvent.click(screen.getByRole('button', { name: 'Review service' })); }
function confirm() { review(); fireEvent.click(screen.getByRole('button', { name: 'Save service' })); }
it('requires review before a canonical Service write and refreshes before closing', async () => {
  await create(); expect(screen.queryByRole('button', { name: 'Save service' })).toBeNull(); review();
  expect(screen.getByRole('dialog').textContent).toContain('QA new service'); expect(client.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save service' })); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(client.post).toHaveBeenCalledWith('/services', { customFields: {}, name: 'QA new service', description: null, durationMinutes: 30 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
});
it('protects dirty drafts and explicitly discards without writing', async () => {
  await create(); fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); expect(screen.getByRole('dialog').textContent).toContain('Discard unsaved changes');
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' })); expect((screen.getByLabelText('Service name') as HTMLInputElement).value).toBe('QA new service');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); fireEvent.click(screen.getByRole('button', { name: 'Discard changes' })); expect(client.post).not.toHaveBeenCalled();
});
it('locks duplicate confirmation and Escape while the request is pending', async () => {
  vi.mocked(client.post).mockReturnValue(new Promise(() => undefined)); await create(); review();
  const save = screen.getByRole('button', { name: 'Save service' }); fireEvent.click(save); fireEvent.click(save); fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(client.post).toHaveBeenCalledTimes(1)); expect(screen.queryByText('Discard unsaved changes?')).toBeNull(); expect(screen.getByRole('dialog').textContent).toContain('Review');
});
it('keeps a rejected draft editable without retrying until it is reviewed again', async () => {
  vi.mocked(client.post).mockRejectedValue(new AxiosError('Validation rejected', 'ERR_BAD_REQUEST', undefined, undefined, { status: 400, data: { message: 'Validation rejected' }, statusText: '', headers: {}, config: {} as never }));
  await create(); confirm(); await screen.findByRole('button', { name: 'Return to service editor' }); fireEvent.click(screen.getByRole('button', { name: 'Return to service editor' }));
  expect((screen.getByLabelText('Service name') as HTMLInputElement).value).toBe('QA new service'); expect(client.post).toHaveBeenCalledTimes(1);
});
it('prevents blind replay and reopening after an uncertain create', async () => {
  vi.mocked(client.post).mockRejectedValue(new Error('Response lost')); await create(); confirm(); await waitFor(() => expect(screen.getByRole('button', { name: 'Save service' }).hasAttribute('disabled')).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(screen.getByRole('button', { name: 'Create service' }).hasAttribute('disabled')).toBe(true); expect(screen.getByRole('alert').textContent).toContain('uncertain'); expect(client.post).toHaveBeenCalledTimes(1);
});
it('isolates a draft and aborts an old pending response when branch authority changes', async () => {
  vi.mocked(client.post).mockReturnValue(new Promise(() => undefined)); await create(); confirm(); await waitFor(() => expect(client.post).toHaveBeenCalledTimes(1));
  const signal = vi.mocked(client.post).mock.calls[0][2]?.signal;
  useAppStore.setState({ activeBranchId: 'qa-other-branch' }); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(signal?.aborted).toBe(true);
});
it('does not expose the Service editor without services.manage', () => {
  useAppStore.setState({ user: { id: 'qa-user', permissions: ['services.read'] } as never }); mount(); expect(screen.queryByRole('button', { name: 'Create service' })).toBeNull();
});
it.each([[1, 'Not available'], [2, 'Availability unconfirmed']] as const)(
  'distinguishes an absent service with %s branch pages and includes visible action text in accessible names',
  async (totalPages, expected) => {
    const absent = { ...service, id: 'qa-absent', name: 'QA not in branch result' };
    vi.mocked(client.get).mockImplementation(async (_url, config) => ({ data: {
      data: (config?.params as { scope?: string } | undefined)?.scope === 'branch' ? [service] : [service, absent], pagination: { totalPages },
    } }) as never);
    mount();
    await screen.findByRole('heading', { name: absent.name });
    const card = (name: string) => within(screen.getAllByRole('article').find(article => within(article).queryByRole('heading', { name }))!);
    const shown = card(service.name);
    await shown.findByText('Available', { exact: true });
    expect(card(absent.name).getByText(expected, { exact: true })).toBeTruthy();
    for (const button of shown.getAllByRole('button')) {
      expect(button.getAttribute('aria-label')).toContain(button.textContent?.trim());
    }
    expect(client.get).toHaveBeenCalledWith('/services', expect.objectContaining({ params: expect.objectContaining({ scope: 'organization', page: 1, limit: 20 }) }));
  },
);
it('captures edit identity and does not turn metadata updates into provider assignment', async () => {
  mount(); fireEvent.click(await screen.findByRole('button', { name: 'Edit QA existing' })); await screen.findByLabelText('Service name');
  fireEvent.change(screen.getByLabelText('Service name'), { target: { value: 'QA edited' } }); confirm(); await waitFor(() => expect(client.patch).toHaveBeenCalledTimes(1));
  expect(client.patch).toHaveBeenCalledWith('/services/qa-service', expect.objectContaining({ name: 'QA edited', active: true }), expect.any(Object)); expect(client.put).not.toHaveBeenCalled();
});
it('guards route navigation without losing the canonical draft on cancellation', async () => {
  await create(); fireEvent.click(screen.getByRole('link', { name: 'Leave Services' })); expect(screen.getByRole('dialog').textContent).toContain('Discard unsaved Service changes');
  fireEvent.click(screen.getByRole('button', { name: 'Keep service draft' })); expect((screen.getByLabelText('Service name') as HTMLInputElement).value).toBe('QA new service'); expect(client.post).not.toHaveBeenCalled();
});
it('treats post-commit refresh failure as uncertain even if the read was rejected with 400', async () => {
  const get = vi.mocked(client.get).getMockImplementation()!;
  vi.mocked(client.post).mockImplementation(async () => { vi.mocked(client.get).mockRejectedValue(new AxiosError('Read rejected', undefined, undefined, undefined, { status: 400, data: {}, statusText: '', headers: {}, config: {} as never })); return { data: service }; });
  await create(); confirm(); await waitFor(() => expect(screen.getByRole('button', { name: 'Save service' }).hasAttribute('disabled')).toBe(true));
  expect(screen.queryByRole('button', { name: 'Return to service editor' })).toBeNull(); expect(client.post).toHaveBeenCalledTimes(1); vi.mocked(client.get).mockImplementation(get);
});

it('spends one catalogue GET on a burst of 12 keystrokes and aborts an obsolete read', async () => {
  vi.useFakeTimers();
  try {
    const original = vi.mocked(client.get).getMockImplementation()!;
    let staleSignal: AbortSignal | undefined;
    vi.mocked(client.get).mockImplementation((url, config) => {
      const params = config?.params as { scope?: string; search?: string } | undefined;
      if (url === '/services' && params?.scope === 'organization' && !params.search) {
        staleSignal = config?.signal as AbortSignal;
        return new Promise(() => undefined);
      }
      return original(url, config);
    });
    mount();
    const search = screen.getByRole('searchbox', { name: 'Search services' });
    const catalogueReads = () => vi.mocked(client.get).mock.calls.filter(([url, config]) =>
      url === '/services' && (config?.params as { scope?: string } | undefined)?.scope === 'organization');
    expect(catalogueReads()).toHaveLength(1);
    for (let length = 1; length <= 12; length++) {
      fireEvent.change(search, { target: { value: 'Consultation'.slice(0, length) } });
      await act(() => vi.advanceTimersByTimeAsync(20));
    }
    expect(staleSignal?.aborted).toBe(true);
    expect(catalogueReads()).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(catalogueReads()).toHaveLength(2);
    expect(catalogueReads()[1]?.[1]?.params).toMatchObject({ search: 'Consultation', page: 1 });
  } finally {
    vi.useRealTimers();
  }
});