import '../DailyOperations.css';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Plus, Pencil, ArrowLeft, Phone, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import { client } from '../../api/client';
import { getErrorMessage } from '../../api/errors';
import { useAppStore } from '../../store/useAppStore';
import { type Paginated } from '../../hooks/useQueue';
import { AdvancedModal } from '../../components/ui/AdvancedModal';
import { AdvancedTable, type Column } from '../../components/ui/AdvancedTable';
import { Input } from '../../components/ui/Input';
import { EmptyState } from '../../components/ui/EmptyState';
import { TechnicalDetails } from '../../components/ui/TechnicalDetails';
import { AppPage, PageHeader, SearchField, FilterPanel, FilterChip, StatusBadge, DetailSection, Skeleton, ErrorState } from '../../components/ui/WorkspacePrimitives';
import { useDynamicForm } from '../../hooks/useDynamicForm';
import { CustomerFormFields } from '../../components/forms/CustomerFormFields';
import { customerPhoneError, saveCustomer } from '../../utils/customerDraft';
import { CustomerCrmContext } from '../../components/crm/CustomerCrmContext';
import { EntityFields } from '../../components/forms/EntityFields';
import { uncertainWrite } from '../../utils/mutationOutcome';

interface Customer { id: string; name: string; phone: string | null; notes: string | null; status: 'active' | 'inactive'; createdAt?: string; updatedAt?: string }
const blank = { name: '', phone: '', notes: '', status: 'active' as Customer['status'] };
const canonicalForm = (customer: Customer | null) => customer ? { name: customer.name, phone: customer.phone ?? '', notes: customer.notes ?? '', status: customer.status } : blank;
const status = (customer: Customer) => <StatusBadge tone={customer.status === 'active' ? 'success' : 'neutral'}>{customer.status === 'active' ? 'Active' : 'Inactive'}</StatusBadge>;
const recordDate = (value?: string) => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not available';
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value)) + ' UTC';
};

export default function CustomersPage() {
  const { activeTenantId, activeBranchId, user } = useAppStore();
  const canManage = user?.permissions?.includes('customers.manage');
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  // Only page size is persisted in the URL. Names, phones and filter values
  // remain ephemeral, never in browser storage or shared URLs.
  const limit = [10,20,50,100].includes(Number(params.get('limit'))) ? Number(params.get('limit')) : 20;
  const [filterField, setFilterField] = useState('');
  const [filterValue, setFilterValue] = useState('');
  const [filterOperator, setFilterOperator] = useState('eq');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null | undefined>(undefined);
  const [detail, setDetail] = useState<string | null>(params.get('customer'));
  const [form, setForm] = useState(blank);
  const submitted = useRef(false);
  const [discard, setDiscard] = useState(false);
  const fields = useDynamicForm('customer', editing?.id);
  const filterDefinition = fields.schema?.definitions.find(f => f.key === filterField);
  const filterable = fields.schema?.definitions.filter(f => f.status === 'active' && f.filterable && f.field_type !== 'multiselect') ?? [];
  const filtering = Boolean(search || (filterField && filterValue));
  const cache = useQueryClient();
  const accessScope = [user?.id, activeTenantId, activeBranchId, user?.permissions?.join(',')];
  useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = setTimeout(() => { setDebouncedSearch(search); setPage(1); }, 250);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch]);
  const customerListKey = ['operational-customers', ...accessScope, debouncedSearch, page, limit, filterField, filterValue, filterOperator];
  const customers = useQuery({ queryKey: customerListKey, enabled: Boolean(activeTenantId && search === debouncedSearch), queryFn: async ({ signal }) => (await client.get<Paginated<Customer>>('/customers', { signal, params: { search: debouncedSearch || undefined, page, limit, ...(filterField && filterValue ? { field: filterField, value: filterValue, operator: filterOperator } : {}) } })).data });
  const selected = useQuery({ queryKey: ['customer-detail', ...accessScope, detail], enabled: Boolean(detail && activeTenantId), queryFn: async ({ signal }) => (await client.get<{ data: Customer }>(`/customers/${detail}`, { signal })).data.data });
  const save = useMutation({
    mutationFn: async () => {
      return saveCustomer(form, fields.patch, editing?.id, editing?.phone);
    },
    onSuccess: async () => {
      await Promise.all(['form-values', 'operational-customers', 'customer-detail', 'customer-dues-customers', 'dashboardStats'].map(key => cache.invalidateQueries({ queryKey: [key] })));
      setEditing(undefined); setDiscard(false); toast.success('Customer saved');
    },
    onSettled: () => { submitted.current = false; },
  });
  const updateSearch = (value: string) => {
    if (value !== debouncedSearch) void cache.cancelQueries({ queryKey: customerListKey, exact: true });
    setSearch(value);
  };
  const open = (customer: Customer | null) => { fields.reset(); save.reset(); setDiscard(false); setEditing(customer); setForm(canonicalForm(customer)); };
  const phoneError = customerPhoneError(form.phone, editing?.phone);
  // A create has no command key. A lost response must not encourage replay.
  const uncertainCreate = editing === null && uncertainWrite(save.error);
  const dirty = JSON.stringify(form) !== JSON.stringify(canonicalForm(editing ?? null)) || Object.keys(fields.patch).length > 0;
  const closeForm = () => { if (save.isPending || submitted.current) return; if (dirty) setDiscard(true); else setEditing(undefined); };
  useEffect(() => {
    if (editing === undefined || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [editing, dirty]);
  const clear = () => { setSearch(''); setDebouncedSearch(''); setFilterField(''); setFilterValue(''); setPage(1); };
  const clearSearch = () => { setSearch(''); setDebouncedSearch(''); setPage(1); };
  const clearFilter = () => { setFilterField(''); setFilterValue(''); setFilterOperator('eq'); setPage(1); };
  const identity = (customer: Customer) => <div className="customer-name"><span className="record-avatar" aria-hidden="true">{customer.name.slice(0,1).toUpperCase()}</span><h2><button className="record-open" onClick={() => setDetail(customer.id)}>{customer.name}</button></h2></div>;
  const actions = (customer: Customer) => <div className="record-actions customer-row-actions"><button className="quiet-button" aria-label={`View ${customer.name}`} onClick={() => setDetail(customer.id)}>View</button>{canManage && <button className="quiet-button customer-edit-action" aria-label={`Edit ${customer.name}`} onClick={() => open(customer)}><Pencil size={16} aria-hidden="true" />Edit</button>}</div>;
  const columns: Column<Customer>[] = [
{ header: 'Customer', accessor: 'name', cell: ({ row }) => <div className="customer-name"><span className="record-avatar" aria-hidden="true">{row.name.slice(0,1).toUpperCase()}</span><h2><button className="record-open" onClick={() => setDetail(row.id)}>{row.name}</button></h2></div> },
    { header: 'Phone', accessor: 'phone', cell: ({ row }) => row.phone ? <span className="customer-contact"><Phone size={14} aria-hidden="true" />{row.phone}</span> : <span className="muted">Not supplied</span> },
    { header: 'Status', accessor: 'status', cell: ({ row }) => status(row) },
    { header: 'Actions', accessor: 'actions', align: 'right', cell: ({ row }) => actions(row) },
  ];
  return <AppPage className="customers-workspace daily-workspace"><PageHeader title="Customers" description="Organization directory" actions={canManage && <button className="action-link" onClick={() => open(null)}><Plus size={18} aria-hidden="true" />Create customer</button>} />
    {!canManage && <p className="customer-access-note muted">Read-only access · You can view customer information in this organization.</p>}
    <section className="panel customer-controls" aria-label="Find customers"><div className="customer-tools"><div className="customer-search"><SearchField label="Search customers" placeholder="Find by name or phone" maxLength={200} value={search} onChange={e => updateSearch(e.target.value)} />{search && <button className="quiet-button" onClick={clearSearch} aria-label="Clear customer search">Clear</button>}</div>{filterable.length > 0 && <FilterPanel open={filtersOpen} onToggle={() => setFiltersOpen(value => !value)} count={filterField && filterValue ? 1 : 0}>
      <label className="field">Custom field filter<select value={filterField} onChange={e => { setFilterField(e.target.value); setFilterValue(''); setFilterOperator('eq'); setPage(1); }}><option value="">All customers</option>{filterable.map(f => <option key={f.id} value={f.key}>{f.label}</option>)}</select></label>
      {filterDefinition && <><label className="field">Comparison<select value={filterOperator} onChange={e => { setFilterOperator(e.target.value); setPage(1); }}><option value="eq">Equals</option>{['number','currency','date','datetime'].includes(filterDefinition.field_type) && <><option value="gte">At least / on or after</option><option value="lte">At most / on or before</option></>}</select></label>{['select','radio','checkbox'].includes(filterDefinition.field_type) ? <label className="field">Filter value<select value={filterValue} onChange={e => { setFilterValue(e.target.value); setPage(1); }}><option value="">Choose a value</option>{filterDefinition.field_type === 'checkbox' ? <><option value="true">Yes</option><option value="false">No</option></> : filterDefinition.options.map(o => <option key={o.id} value={o.id}>{o.label}{o.status === 'archived' ? ' (archived)' : ''}</option>)}</select></label> : <Input label="Filter value" value={filterValue} maxLength={1000} onChange={e => { setFilterValue(e.target.value); setPage(1); }} />}</>}
    </FilterPanel>}</div>
    <div className="list-context customer-list-context"><p className="muted"><Users size={14} aria-hidden="true" />Organization-wide directory · Alphabetical server order</p>{filtering && <div className="customer-active-filters" aria-label="Active customer filters">{search && <FilterChip label="Customer search" onRemove={clearSearch} />}{filterField && filterValue && <FilterChip label={filterDefinition?.label ?? 'Custom field'} onRemove={clearFilter} />}<button className="quiet-button" onClick={clear}>Reset all</button></div>}</div></section>
    {fields.error && <p role="alert">Custom field configuration unavailable. <button className="quiet-button" onClick={fields.retry}>Retry fields</button></p>}
<AdvancedTable className="customer-directory" mode="server" columns={columns} data={customers.data?.data ?? []} rowKey={row => row.id} onRowClick={row => setDetail(row.id)} loading={customers.isPending || search !== debouncedSearch} error={customers.isError ? getErrorMessage(customers.error, 'Customers could not be loaded. Your search and filters are still available.') : null} onRetry={() => void customers.refetch()} retryLabel="Retry customers" emptyState={<EmptyState title={filtering ? 'No matching customers' : 'No customers yet'} description={filtering ? 'Try another name, phone number or field filter. Resetting filters does not change customer records.' : canManage ? 'Start with a name. Phone and notes can be added later.' : 'Customers added by an authorized team member will appear here.'} action={filtering ? 'Clear search' : canManage ? 'Create your first customer' : undefined} onAction={filtering ? clear : () => open(null)} />} server={{ search: debouncedSearch, page, pageSize: limit, total: customers.data?.pagination.total ?? 0, totalPages: customers.data?.pagination.totalPages ?? 1, onPage: setPage, onPageSize: size => { const next = new URLSearchParams(params); next.set('limit', String(size)); setParams(next, { replace: true }); setPage(1); } }} mobileCard={customer => <article className="panel mobile-record-card customer-card"><div className="customer-card-status">{status(customer)}</div>{identity(customer)}<p className="customer-contact muted"><Phone size={14} aria-hidden="true" />{customer.phone ?? 'No phone supplied'}</p>{actions(customer)}</article>} />
    <AdvancedModal className="customer-editor daily-dialog" isOpen={editing !== undefined} onClose={closeForm} title={discard ? 'Discard unsaved changes?' : editing ? 'Edit customer' : 'Create customer'} size="xl" closeOnBackdropClick={!save.isPending} closeOnEscape={!save.isPending} actions={discard ? <><button className="quiet-button" onClick={() => setDiscard(false)}>Keep editing</button><button className="danger-button" onClick={() => { setDiscard(false); setEditing(undefined); }}>Discard changes</button></> : <><button className="quiet-button" disabled={save.isPending} onClick={closeForm}>Cancel</button><button className="action-link" form="customer-form" type="submit" disabled={save.isPending || uncertainCreate || !fields.ready || !fields.valid || Boolean(fields.error) || !form.name.trim() || Boolean(phoneError)}>{save.isPending ? 'Saving…' : 'Save customer'}</button></>}>
      {discard ? <p>{uncertainCreate ? 'The creation outcome is unconfirmed. Check the directory before another attempt. Discarding this local draft does not undo a possibly saved record.' : 'Your changes have not been saved. Discard them or return to the form.'}</p> : <form id="customer-form" className="page-stack customer-form" aria-busy={save.isPending || !fields.ready} onSubmit={event => { event.preventDefault(); if (canManage && !submitted.current && !save.isPending && !uncertainCreate && fields.ready && fields.valid && !fields.error && !phoneError && form.name.trim()) { submitted.current = true; save.mutate(); } }}>
        <div className="customer-form-intro"><p>{editing ? 'Update this customer’s contact details and status.' : 'Start with a name. Phone and notes are optional.'}</p><p className="muted">Required fields are marked. Additional fields follow your organization’s form layout.</p></div>
        {fields.error && <ErrorState title="Form configuration unavailable" message="Reload the authorized fields before saving." retry={fields.retry} retryLabel="Retry fields" />}
        {!fields.ready && !fields.error && <Skeleton label="Loading customer form…" />}
        <CustomerFormFields form={form} setForm={setForm} fields={fields} editing={Boolean(editing)} originalPhone={editing?.phone} />
        {save.isPending && <p role="status" className="muted">Saving customer information… Please keep this form open.</p>}
        {save.isError && <div role="alert" className="customer-save-error"><h3>{uncertainCreate ? 'Creation outcome needs checking' : 'Customer could not be saved'}</h3><p>{getErrorMessage(save.error, 'The request could not be completed.')}</p><p>{uncertainCreate ? 'The customer may already have been created. Do not submit again. Keep this draft until you can check the Customer directory.' : 'Your draft is still here. Review the message and try saving again.'}</p></div>}
      </form>}
    </AdvancedModal>
    <AdvancedModal className="customer-detail-drawer daily-dialog" isOpen={Boolean(detail)} onClose={() => setDetail(null)} title="Customer details" size="xl" presentation="drawer" actions={<><button className="quiet-button" onClick={() => setDetail(null)}><ArrowLeft size={16} aria-hidden="true" />Back to customers</button>{canManage && selected.data && <button className="action-link" onClick={() => { setDetail(null); open(selected.data!); }}><Pencil size={16} aria-hidden="true" />Edit customer</button>}</>}>
      {selected.isPending ? <Skeleton label="Loading customer details…" /> : selected.isError ? <ErrorState title="Customer details could not be loaded" message="The customer may be unavailable in this workspace. Return to the directory or retry without changing the record." retry={() => void selected.refetch()} retryLabel="Retry details" /> : selected.data ? <div className="page-stack customer-details"><div className="detail-identity"><span className="record-avatar" aria-hidden="true">{selected.data.name.slice(0,1).toUpperCase()}</span><div><p className="eyebrow">Customer record</p><h3>{selected.data.name}</h3>{status(selected.data)}</div></div><DetailSection title="Contact"><dl className="customer-facts"><div><dt>Phone</dt><dd className="customer-contact"><Phone size={16} aria-hidden="true" />{selected.data.phone ?? 'No phone supplied'}</dd></div></dl></DetailSection><DetailSection title="Notes"><p className={selected.data.notes ? '' : 'muted'}>{selected.data.notes || 'No notes added'}</p></DetailSection><DetailSection title="Additional information"><EntityFields entity="customer" id={selected.data.id} /></DetailSection><CustomerCrmContext customerId={selected.data.id} /><DetailSection title="Record information"><dl className="customer-facts"><div><dt>Created</dt><dd>{recordDate(selected.data.createdAt)}</dd></div><div><dt>Last updated</dt><dd>{recordDate(selected.data.updatedAt)}</dd></div></dl></DetailSection><TechnicalDetails values={{ 'Customer identifier': selected.data.id }} /></div> : <EmptyState title="Customer unavailable" description="Return to the directory and choose an available customer in this organization." />}
    </AdvancedModal>
    {!activeBranchId && <p className="muted">Select a branch before creating a customer.</p>}
  </AppPage>;
}
