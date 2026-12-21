import { skipToken, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { SlidersHorizontal, ArrowUp, ArrowDown, CircleAlert, ArrowUpRight, ChevronRight } from 'lucide-react';
import { client } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { visibleDestinations, navigationGroup, navigationGroups } from '../components/layout/navigation';
import { NavigationIcon } from '../components/layout/NavigationIcon';
import { arrangeWidgets, groupedCount, groupedRupees, type DashboardData } from '../components/analytics/contracts';
import { AppPage, ErrorState, PageHeader, SectionHeader, Skeleton, StatusBadge } from '../components/ui/WorkspacePrimitives';
import { useOperationalScope } from '../hooks/useOperationalContext';
import type { NotificationData } from '../components/analytics/contracts';
import './Dashboard.css';

const attentionKeys = new Set(['crm-overdue','inventory','hr-pending','invitations','purchasing-partial']);
export default function Dashboard() {
  const { user, entitlements, activeTenantId, activeBranchId, isPlatformOperator } = useAppStore();
  const permissions = user?.permissions ?? [];
  const items = visibleDestinations(permissions, entitlements, isPlatformOperator);
  const stats = useQuery({ queryKey: ['dashboardStats', user?.id, activeTenantId, activeBranchId, permissions, entitlements], staleTime: 30_000, queryFn: async ({ signal }) => (await client.get<{ data: DashboardData }>('/analytics/dashboard', { signal })).data.data });
  const [customize, setCustomize] = useState(false);
  const cache = useQueryClient();
  const scope = JSON.stringify([user?.id, activeTenantId, activeBranchId, permissions, entitlements]);
  const [draft, setDraft] = useState<{ scope: string; layout: DashboardData['layout'] } | null>(null);
  const save = useMutation({
    mutationFn: (layout: DashboardData['layout']) => client.put('/analytics/dashboard/layout', layout),
    onMutate: async layout => { await cache.cancelQueries({ queryKey: ['dashboardStats', user?.id, activeTenantId, activeBranchId] }); cache.setQueriesData<DashboardData>({ queryKey: ['dashboardStats', user?.id, activeTenantId, activeBranchId] }, old => old ? { ...old, layout } : old); },
    onError: () => cache.invalidateQueries({ queryKey: ['dashboardStats'] }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['dashboardStats'] }),
    onSettled: () => setDraft(null),
  });
  const data = stats.data ? { ...stats.data, layout: draft?.scope === scope ? draft.layout : stats.data.layout } : undefined;
  const persist = (layout: DashboardData['layout']) => { if (save.isPending) return; setDraft({ scope, layout }); save.mutate(layout); };
  const allowed = data?.widgets.filter(widget => items.some(item => item.path === widget.path)) ?? [];
  const order = data ? [...data.layout.order.filter(key => allowed.some(widget => widget.key === key)), ...allowed.map(widget => widget.key).filter(key => !data.layout.order.includes(key))] : [];
  const move = (key: string, direction: number) => {
    if (!data) return;
    const next = [...order], index = next.indexOf(key), other = index + direction;
    if (other < 0 || other >= next.length) return;
    [next[index], next[other]] = [next[other]!, next[index]!]; persist({ ...data.layout, order: next });
  };
  // Actions are chosen by live permissions, never by trusting a role label.
  const quickPaths = ['/queue','/tasks','/appointments','/customers','/crm','/hr','/inventory','/staff'];
  const quick = quickPaths.flatMap(path => items.filter(item => item.path === path)).slice(0, 4);
  const arranged = data ? arrangeWidgets(allowed, order, data.layout.hidden) : [];
  const attention = arranged.filter(widget => attentionKeys.has(widget.key) && /^\d+$/.test(widget.value) && BigInt(widget.value) > 0n);

  // Observe the bell's scoped cache only. This view never fetches or polls.
  const operationalScope = useOperationalScope();
  const inbox = useQuery<NotificationData>({
    queryKey: ['notifications', ...operationalScope, 1, false, ''],
    queryFn: skipToken,
  });
  const platformItems = items.filter(item => item.operator);
  const businessDate = data?.businessDate;
  const date = businessDate ? new Date(businessDate + 'T00:00:00Z') : undefined;
  return <AppPage className="dashboard-workspace"><PageHeader title={`Welcome, ${user?.name ?? 'team member'}`} actions={<button className="quiet-button" aria-expanded={customize} aria-controls="dashboard-customization" onClick={() => setCustomize(value => !value)}><SlidersHorizontal size={18} aria-hidden="true" /><span>Customize dashboard</span></button>} />
    {date && Number.isFinite(date.getTime()) && <p className="overview-date">
      <time dateTime={businessDate}>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date)}</time>
      <span> · {data?.timezone}</span>
    </p>}
    {stats.isPending && <Skeleton label="Loading current activity…" rows={4} />}
    {stats.isError && <ErrorState title="Current activity could not be loaded" message="Your shortcuts remain available. Retry to load the latest server summary." retry={() => void stats.refetch()} retryLabel="Retry activity" />}
    {data && <>
      {save.isError && <ErrorState title="Dashboard layout could not be saved" message="The layout may have changed on another device. Reload activity before retrying." retry={() => { save.reset(); void stats.refetch(); }} retryLabel="Reload activity" />}
      <section id="dashboard-customization" hidden={!customize} className="panel page-stack" aria-label="Dashboard customization"><SectionHeader title="Make this overview yours" description="Hide or reorder authorized widgets. Changes sync to your account." actions={<button className="quiet-button" disabled={save.isPending} onClick={() => persist({ order: [], hidden: [], version: data.layout.version })}>Reset layout</button>} /><ol className="widget-settings">{order.map((key, index) => { const widget = allowed.find(w => w.key === key)!; return <li key={key}><label><input type="checkbox" checked={!data.layout.hidden.includes(key)} disabled={save.isPending} onChange={event => persist({ ...data.layout, order, hidden: event.target.checked ? data.layout.hidden.filter(k => k !== key) : [...data.layout.hidden, key] })} />{widget.label}</label><div><button className="icon-button" disabled={save.isPending || index === 0} aria-label={`Move ${widget.label} up`} onClick={() => move(key,-1)}><ArrowUp size={18} aria-hidden="true" /></button><button className="icon-button" disabled={save.isPending || index === order.length - 1} aria-label={`Move ${widget.label} down`} onClick={() => move(key,1)}><ArrowDown size={18} aria-hidden="true" /></button></div></li>; })}</ol><p role="status" className="muted">{save.isPending ? 'Saving layout…' : 'Use the arrows to reorder on keyboard or touch.'}</p></section>

      <section aria-label="Workspace metrics" className="overview-strip">
        {arranged.map(widget => <Link className="overview-reading" key={widget.key} to={widget.path}>
          <div><NavigationIcon path={widget.path} /><h2>{widget.label}</h2><ArrowUpRight size={15} aria-hidden="true" /></div>
          <strong>{widget.format === 'money' ? groupedRupees(widget.value) : groupedCount(widget.value)}</strong>
          <span>{widget.description}</span>
        </Link>)}
        {allowed.length === 0 && <p>No metrics are available for your current access. Personal settings are always available.</p>}
        {allowed.length > 0 && !arranged.length && <div><p>All your widgets are hidden.</p><button className="quiet-button" onClick={() => setCustomize(true)}>Choose visible widgets</button></div>}
      </section>
    </>}
    <div className="overview-columns">
      {attention.length > 0 && <section className="overview-block" aria-label="Attention needed">
          <h2><CircleAlert size={18} aria-hidden="true" />Needs attention</h2>
          {attention.map(widget => <Link key={widget.key} to={widget.path}>
            <StatusBadge tone="warning">{groupedCount(widget.value)}</StatusBadge>
            <span>{widget.label}</span><ChevronRight size={16} aria-hidden="true" />
          </Link>)}
        </section>}
      <section className="overview-block" aria-label="Quick actions">
        <h2>Quick actions</h2>
        <div className="overview-actions">{quick.map(item => <Link key={item.path} to={item.path}>
          <NavigationIcon path={item.path} /><span>{item.name}</span><ChevronRight aria-hidden="true" size={16} />
        </Link>)}</div>
        {!quick.length && <p className="muted">No operational workflows are available for your current access.</p>}
      </section>
        <section className="overview-block" aria-label="Workspace updates">
          <h2>Recent notifications</h2>
          {inbox.isSuccess && inbox.data && (inbox.data.rows.length
            ? <ul>{inbox.data.rows.slice(0,3).map(row => <li key={row.id}>{row.title}</li>)}</ul>
            : <p className="muted">New workspace updates will appear here.</p>)}
          {inbox.isError && <p role="status">Updates unavailable</p>}
          <Link className="overview-inbox" to="/notifications">Open inbox <ArrowUpRight size={16} aria-hidden="true" /></Link>
        </section>
    </div>
    <details className="dashboard-directory"><summary><span>Your workspace</span><span className="muted">Browse all workflows</span></summary><div className="dashboard-discovery">{navigationGroups.map(group => { const members = items.filter(item => !item.operator && item.path !== '/dashboard' && navigationGroup(item) === group); return members.length > 0 && <section className="discovery-group" key={group}><h3>{group}</h3><div className="workspace-destinations">{members.map(item => <Link className="quiet-button" key={item.path} to={item.path}><NavigationIcon path={item.path} /><span>{item.name}</span></Link>)}</div></section>; })}</div></details>
    {platformItems.length > 0 && <section className="panel operator-workspace" aria-label="Operator workspace"><SectionHeader title="Platform operations" description="Separate operator tools. Organization data remains scoped to your active membership." /><div className="record-actions">{platformItems.map(item => <Link className="quiet-button" to={item.path} key={item.path}>{item.name}</Link>)}</div></section>}
  </AppPage>;
}
