import {afterEach,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,within} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import OrganizationPage from '../pages/Settings/OrganizationPage';
import {client} from '../api/client';
import {useAppStore} from '../store/useAppStore';
import {visibleDestinations} from '../components/layout/navigation';
afterEach(() => vi.restoreAllMocks());
const setup=(section:'roles'|'branches'|'overview'|'audit')=>{useAppStore.setState({activeTenantId:'fixture',activeBranchId:'fixture-branch'});return render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:1,retryDelay:0}}})}><MemoryRouter><OrganizationPage section={section}/></MemoryRouter></QueryClientProvider>);};
it('CORE navigation is independent of Queue and platform authority',()=>{const paths=visibleDestinations(['customers.read','services.read'],null,false).map(p=>p.path);expect(paths).toContain('/customers');expect(paths).toContain('/services');expect(paths).not.toContain('/queue');expect(paths).not.toContain('/platform');});
it('custom role catalogue is loaded from server, unknown frontend authority is not invented',async()=>{
  useAppStore.setState({user:{id:'fixture',tenantId:'fixture',role:'admin',permissions:['roles.read','roles.manage','customers.read']}});
  vi.spyOn(client,'get').mockResolvedValue({data:{data:{catalogue:[{key:'customers.read',label:'Server customer label',description:'Server description',category:'Customers'}],system:[],custom:[]}}});
  setup('roles');await screen.findByText('No custom roles yet.');fireEvent.click(screen.getByRole('button',{name:'Create role'}));expect(screen.getByRole('checkbox',{name:/Server customer label/})).toBeTruthy();expect(screen.queryByText('platform.operator')).toBeNull();
});
it('readonly branch viewer has no create control and gets explicit empty state',async()=>{useAppStore.setState({user:{id:'fixture',tenantId:'fixture',role:'staff',permissions:['branches.read']}});vi.spyOn(client,'get').mockResolvedValue({data:{data:[]}});setup('branches');await screen.findByText('No matching branches.');expect(screen.queryByRole('button',{name:'Create branch'})).toBeNull();});
it('organization failures show retry, without a fabricated success state',async()=>{useAppStore.setState({user:{id:'fixture',tenantId:'fixture',role:'admin',permissions:['organization.read']}});vi.spyOn(client,'get').mockRejectedValue(new Error('Unavailable'));setup('overview');await screen.findByRole('alert');expect(screen.getByRole('button',{name:'Retry'})).toBeTruthy();expect(screen.queryByText('Business profile')).toBeNull();});
it('audit projection displays human actor and does not expose payload details',async()=>{useAppStore.setState({user:{id:'fixture',tenantId:'fixture',role:'admin',permissions:['audit.read']}});vi.spyOn(client,'get').mockResolvedValue({data:{data:[{id:'fixture-event',actor:'Fixture actor',action:'role.created',occurred_at:'2026-10-06T00:00:00Z'}]}});setup('audit');await screen.findByText('role · created');expect(screen.getByText(/Fixture actor/)).toBeTruthy();expect(screen.queryByText('fixture-event')).toBeNull();});
it('module summary uses server role permissions without enabling unsubscribed modules',async()=>{
  useAppStore.setState({entitlements:null,user:{id:'fixture',tenantId:'fixture',role:'admin',permissions:['organization.read','roles.read']}});
  vi.spyOn(client,'get').mockImplementation(async path=>({data:{data:path==='/roles'?{catalogue:[],system:[],custom:[{id:'fixture-role',name:'Queue reader',status:'active',permissions:['queue.read']}]}:{name:'Fixture workspace',type:'shop',active_staff:1,active_branches:1,custom_roles:1,pending_invitations:0}}}));
  setup('overview');await screen.findByText('Queue reader · View: Allowed · Manage: Denied');expect(screen.getAllByText(/Subscription: Not enabled/)).toHaveLength(7);
});

const fixtureBranch = {
  id: 'fixture-branch',
  name: 'Main',
  code: 'main',
  timezone: 'Asia/Kolkata',
  status: 'active',
  version: 1,
};

function setupBranchForm() {
  useAppStore.setState({ user: { id: 'fixture', tenantId: 'fixture', role: 'admin', permissions: ['branches.read', 'branches.manage'] } });
  vi.spyOn(client, 'get').mockResolvedValue({ data: { data: [fixtureBranch] } });
  setup('branches');
}

const responseError = (status: number, message?: string) => ({
  isAxiosError: true,
  response: { status, data: { message } },
});

async function createBranch() {
  const create = screen.getByRole('button', { name: 'Create branch' }) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  fireEvent.change(screen.getByLabelText('Branch name'), { target: { value: 'QA branch' } });
  fireEvent.change(screen.getByLabelText('Branch code'), { target: { value: 'qa-branch' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Active branch' }));
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
}

it.each([
  ['server failure', responseError(500, 'fixture SQL detail')],
  ['network loss', Object.assign(new Error('fixture socket detail'), { isAxiosError: true })],
  ['session recovery', { ...responseError(401, 'fixture session detail'), recovery: { kind: 'explicit-action-required', outcome: 'unknown', automaticReplay: false } }],
])('requires verification without replay or diagnostic disclosure after %s', async (_case, error) => {
  setupBranchForm();
  const post = vi.spyOn(client, 'post').mockRejectedValue(error);
  await createBranch();

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(/couldn’t confirm.*reload.*check the record before trying again/i);
  expect(alert.textContent).not.toMatch(/version|fixture|SQL|socket/i);
  const save = screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(save);

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect((screen.getByRole('button', { name: 'Create branch' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Reload authoritative workspace' })).toBeTruthy();
  expect(post).toHaveBeenCalledExactlyOnceWith('/branches', {
    name: 'QA branch', code: 'qa-branch', timezone: 'Asia/Kolkata', status: 'inactive',
  });
});

it.each([
  [400, undefined, 'Some details are invalid. Check the form and try again.'],
  [400, 'Choose a valid IANA timezone', 'Choose a valid IANA timezone'],
  [403, 'Insufficient permission', 'You don’t have permission to make this change.'],
  [409, 'Branch code already exists in this organization', 'Branch code already exists in this organization'],
  [409, 'Organization staff capacity exceeded', 'Organization staff capacity exceeded'],
  [409, 'The last active branch cannot be deactivated', 'The last active branch cannot be deactivated'],
  [409, 'Branch changed; reload before saving', 'This change conflicts with the current workspace state.'],
  [409, 'fixture constraint detail', 'This change conflicts with the current workspace state.'],
] as const)('distinguishes a confirmed branch rejection (%s, %s)', async (status, message, guidance) => {
  setupBranchForm();
  vi.spyOn(client, 'post').mockRejectedValue(responseError(status, message));
  await createBranch();

  expect((await screen.findByRole('alert')).textContent?.trim()).toBe(guidance);
});

it('shows version guidance for a confirmed stale branch edit', async () => {
  setupBranchForm();
  const patch = vi.spyOn(client, 'patch').mockRejectedValue(responseError(409, 'Branch changed; reload before saving'));
  const row = await screen.findByRole('row', { name: /Main.*active.*Edit Main/i });
  fireEvent.click(within(row).getByRole('button', { name: 'Edit Main' }));
  fireEvent.change(screen.getByLabelText('Branch name'), { target: { value: 'Changed Main' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

  expect((await screen.findByRole('alert')).textContent?.trim()).toBe('Branch changed; reload before saving');
  expect(patch).toHaveBeenCalledExactlyOnceWith('/branches/fixture-branch', {
    name: 'Changed Main', code: 'main', timezone: 'Asia/Kolkata', status: 'active', version: 1,
  });
});
