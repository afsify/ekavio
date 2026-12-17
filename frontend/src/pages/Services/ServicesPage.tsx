import '../DailyOperations.css';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '../../api/client';
import { getErrorMessage } from '../../api/errors';
import { useAppStore } from '../../store/useAppStore';
import { type Paginated, useBranchServices } from '../../hooks/useQueue';
import { AdvancedModal } from '../../components/ui/AdvancedModal';
import { EmptyState } from '../../components/ui/EmptyState';
import { AppPage, PageHeader, SearchField, StatusBadge, Pagination } from '../../components/ui/WorkspacePrimitives';
import './Services.css';
import { EntityFields } from '../../components/forms/EntityFields';
import { useOperationalScope } from '../../hooks/useOperationalContext';
import { ServiceEditor, type Service } from './ServiceEditor';

interface Staff { id: string; membershipId: string; name: string; branchIds: string[] }
interface Provider { membershipId: string; name: string }
// In-memory only, no credentials or record values. Modal/route replacement must
// not make a non-idempotent uncertain command replayable; full reload is explicit.
const uncertainServiceAuthorities = new Set<string>();
export default function ServicesPage() {
  const scope = useOperationalScope();
  return <ServiceWorkspace key={JSON.stringify(scope)} />;
}
function ServiceWorkspace() {
  const scope = useOperationalScope();
  const { activeTenantId, activeBranchId, user } = useAppStore();
  const manage = Boolean(user?.permissions?.includes('services.manage'));
  const staffRead = Boolean(user?.permissions?.includes('staff.read'));
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState({ term: '', page: 1 });
  const term = search.trim();
  const searchSettling = term !== filters.term;
  useEffect(() => {
    if (!searchSettling) return;
    const timeout = window.setTimeout(() => setFilters({ term, page: 1 }), 250);
    return () => window.clearTimeout(timeout);
  }, [searchSettling, term]);
  const [editing, setEditing] = useState<Service | null | undefined>();
  const [verificationRequired, setVerificationRequired] = useState(() => uncertainServiceAuthorities.has(JSON.stringify(scope)));
  const [providerService, setProviderService] = useState<Service | null>(null);
  const cache = useQueryClient();
  const listKey = ['operational-services-admin', ...scope, filters.term, filters.page];
  const services = useQuery({
    queryKey: listKey,
    enabled: Boolean(!searchSettling && activeTenantId && user?.permissions?.includes('services.read')),
    queryFn: async ({ signal }) => (await client.get<Paginated<Service>>('/services', {
      signal, params: { scope: 'organization', search: filters.term || undefined, page: filters.page, limit: 20 },
    })).data,
  });
  const updateSearch = (value: string) => {
    if (value.trim() !== filters.term) void cache.cancelQueries({ queryKey: listKey, exact: true });
    setSearch(value);
  };
  const available = useBranchServices();
  const providers = useQuery({ queryKey: ['service-providers', ...scope, providerService?.id], enabled: Boolean(providerService), queryFn: async ({ signal }) => (await client.get<{ data: Provider[] }>(`/services/${providerService!.id}/providers`, { signal })).data.data });
  const staff = useQuery({ queryKey: ['service-assignment-staff', ...scope], enabled: Boolean(providerService && staffRead), queryFn: async ({ signal }) => (await client.get<{ data: Staff[] }>('/staff', { signal })).data.data });
  const refresh = async () => {
    const keys = [['operational-services-admin', ...scope], ['operational-services', ...scope]];
    if (editing?.id) keys.push(['form-values', ...scope, 'service', editing.id]);
    await Promise.all(keys.map(queryKey => cache.invalidateQueries({ queryKey }, { throwOnError: true })));
  };
  const assign = useMutation({ mutationFn: async (input: { membershipId: string; active: boolean }) => client.put(`/services/${providerService!.id}/providers`, input), onSuccess: () => cache.invalidateQueries({ queryKey: ['service-providers'] }) });
  const open = (service: Service | null) => { if (!verificationRequired) setEditing(service ? structuredClone(service) : null); };
  const branchServiceIds = new Set(available.data?.data.map(service => service.id));
  const completeBranchList = available.isSuccess && available.data.pagination.totalPages <= 1;
  const branchStatus = (service: Service) => {
    if (!activeBranchId) return 'No branch selected';
    if (!service.active) return 'Unavailable while inactive';
    if (branchServiceIds.has(service.id)) return 'Available';
    if (completeBranchList) return 'Not available';
    return 'Availability unconfirmed';
  };
  const total = services.data?.pagination.total;
  const eligibleStaff = staff.data?.filter(person => person.branchIds.includes(activeBranchId ?? '') && !providers.data?.some(provider => provider.membershipId === person.membershipId));
  return <AppPage className="services-workspace"><PageHeader title="Services" description="New services are available in the selected branch. Providers are assigned per branch." actions={manage && <button className="action-link" disabled={!activeBranchId || verificationRequired} onClick={() => open(null)}>Create service</button>} />
    {verificationRequired && <p role="alert">A Service write outcome is uncertain. Check authoritative catalogue records and reload the workspace before starting another Service command. No write was retried.</p>}
    <section className="panel services-toolbar" aria-label="Catalogue search"><SearchField label="Search services" placeholder="Search by service name" maxLength={200} value={search} onChange={(event) => updateSearch(event.target.value)} />{search && <button className="quiet-button" onClick={() => updateSearch('')}>Clear search</button>}</section>
    {!searchSettling && services.isSuccess && typeof total === 'number' &&
      <p role="status" className="services-count">{total} {search ? 'matching ' : ''}{total === 1 ? 'service' : 'services'}</p>}
    {searchSettling || services.isLoading ? <p role="status">Loading services…</p> : services.isError ? <section className="panel" role="alert"><p>{getErrorMessage(services.error, 'Services could not be loaded.')}</p><button className="quiet-button mt-3" onClick={() => void services.refetch()}>Retry services</button></section> : services.data?.data.length === 0 ? <EmptyState title={search ? 'No matching services' : 'No services yet'} description={search ? 'Try a different service name.' : 'Create your first service before booking appointments or issuing tokens.'} action={search ? 'Clear search' : manage ? 'Create your first service' : undefined} onAction={search ? () => updateSearch('') : () => open(null)} /> : <div className="catalogue-grid"><div className="service-columns" aria-hidden="true"><span>Service</span><span>Duration</span><span>Selected branch</span><span>Actions</span></div>{services.data?.data.map((service) => <article className="panel record-card" key={service.id}><div className="service-card-heading"><h2>{service.name}</h2><StatusBadge tone={service.active ? 'success' : 'neutral'}>{service.active ? 'Active' : 'Inactive'}</StatusBadge></div><p className="muted">{service.durationMinutes} minutes</p><p className="service-description">{service.description ?? 'No description added'}</p><p className="service-branch"><strong>Selected branch</strong><span>{branchStatus(service)}</span></p><div className="record-actions">{manage && <button className="quiet-button" aria-label={`Edit ${service.name}`} onClick={() => open(service)}>Edit service</button>}<button className="quiet-button" aria-label={`Providers for ${service.name}`} onClick={() => { assign.reset(); setProviderService(service); }}>{manage ? 'Manage providers' : 'View providers'}</button></div></article>)}</div>}
    {!searchSettling && services.data && <Pagination page={filters.page} totalPages={services.data.pagination.totalPages} onPage={(page) => setFilters(previous => ({ ...previous, page }))} busy={services.isFetching} />}
    {editing !== undefined && manage && <ServiceEditor key={editing?.id ?? 'new'} service={editing} onSaved={refresh} onClose={() => setEditing(undefined)} onUncertain={() => { uncertainServiceAuthorities.add(JSON.stringify(scope)); setVerificationRequired(true); }} />}
    <AdvancedModal className="daily-dialog" isOpen={Boolean(providerService)} onClose={() => setProviderService(null)} title={`Providers · ${providerService?.name ?? ''}`}><div className="service-providers"><p className="muted">Provider assignments apply to the selected branch, not the entire organization catalogue.</p>{providerService&&<EntityFields entity="service" id={providerService.id}/>}{providers.isLoading ? <p role="status">Loading providers…</p> : providers.isError ? <><p role="alert">Providers could not be loaded.</p><button className="quiet-button" onClick={() => void providers.refetch()}>Retry providers</button></> : <section className="service-provider-section"><h2>Assigned in selected branch</h2>{providers.data?.length ? providers.data.map((provider) => <div key={provider.membershipId} className="service-provider-row"><span>{provider.name}</span>{manage && <button className="quiet-button" disabled={assign.isPending} onClick={() => assign.mutate({ membershipId: provider.membershipId, active: false })}>Unassign {provider.name}</button>}</div>) : <p className="muted">No providers assigned. Bookings may remain unassigned.</p>}</section>}
      {manage && staffRead && <section className="service-provider-section"><h2>Available staff</h2><p className="muted">Only staff assigned to this branch are eligible. Assigning a provider does not change the service duration or catalogue status.</p>{staff.isLoading ? <p role="status">Loading staff…</p> : staff.isError ? <><p role="alert">Staff could not be loaded.</p><button className="quiet-button" onClick={() => void staff.refetch()}>Retry staff</button></> : eligibleStaff?.map((person) => <button key={person.membershipId} className="quiet-button" disabled={assign.isPending || providers.isError} onClick={() => assign.mutate({ membershipId: person.membershipId, active: true })}>Assign {person.name}</button>)}{staff.isSuccess && providers.isSuccess && eligibleStaff?.length === 0 && <p className="muted">No additional eligible staff in this branch.</p>}</section>}{assign.isError && <p role="alert" className="error-text">{getErrorMessage(assign.error, 'Assignment could not be saved.')}</p>}</div></AdvancedModal>
  </AppPage>;
}
