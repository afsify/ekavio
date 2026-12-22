import {it,expect,vi,afterEach} from 'vitest';
import {render,screen,cleanup,fireEvent,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import HrPage from '../pages/HR/HrPage';
import {ConfigurationForm,LeaveForm,ScheduleForm,TransitionForm} from '../pages/HR/forms';
import {addDays,localTime,type Context,type Leave} from '../pages/HR/contracts';
import {visibleDestinations} from '../components/layout/navigation';
import {client} from '../api/client';
import {useAppStore} from '../store/useAppStore';
vi.mock('../api/client',()=>({client:{get:vi.fn(),post:vi.fn(),patch:vi.fn(),put:vi.fn()}}));
afterEach(()=>{cleanup();vi.clearAllMocks();vi.useRealTimers();});
const context:Context={types:[{id:'type',name:'QA Leave',description:'',status:'active',requires_reason:true,allow_past:false,minimum_notice_days:0,count_non_working:true,display_order:0,version:1}],templates:[],calendar:null,days:[],timezone:'Asia/Kolkata',businessDate:'2026-10-08',permissions:[]};
const entitlements={modules:[{key:'hr_plus',enabled:true}]} as never;
function setup(element:React.ReactNode,permissions:string[]=[],setupReads?:()=>void){useAppStore.setState({user:{id:'qa',permissions} as never,activeTenantId:'org',activeBranchId:'branch',entitlements});vi.mocked(client.get).mockImplementation(async path=>({data:{data:path==='/hr/context'?context:{data:[],total:0,page:1,limit:20}}}) as never);setupReads?.();const cache=new QueryClient({defaultOptions:{queries:{retry:false}}});render(<QueryClientProvider client={cache}><MemoryRouter>{element}</MemoryRouter></QueryClientProvider>);return cache;}
it('HR self navigation needs entitlement, not broad permissions or Attendance',()=>{expect(visibleDestinations([],entitlements,false).some(d=>d.path==='/hr')).toBe(true);expect(visibleDestinations(['hr_plus.read'],null,false).some(d=>d.path==='/hr')).toBe(false);});
it('DATE arithmetic preserves leap/year dates independently of device time; instants use branch timezone',()=>{expect(addDays('2028-02-28',1)).toBe('2028-02-29');expect(addDays('2026-12-31',1)).toBe('2027-01-01');expect(localTime('2026-10-08T04:00:00Z','Asia/Kolkata')).toContain('9:30');});
it('staff has own empty states and no broad/configuration/Attendance controls',async()=>{setup(<HrPage/>);await screen.findByRole('heading',{name:'My Leave'});expect(screen.queryByRole('button',{name:'Leave Types'})).toBeNull();expect(screen.queryByRole('button',{name:'Shifts'})).toBeNull();expect(screen.queryByRole('link',{name:'Recorded Attendance (separate)'})).toBeNull();await screen.findByText('No published shifts in this window.');expect(vi.mocked(client.get).mock.calls.some(([p])=>p==='/hr/leave'||p==='/hr/availability')).toBe(false);});
it('exposes the selected workforce window and preserves the branch-local date query', async () => {
  setup(<HrPage/>);
  const requestedWindow = (to: string) => vi.mocked(client.get).mock.calls.some(([path, config]) => {
    const params = config?.params as { from?: string; to?: string } | undefined;
    return path === '/hr/context' && params?.from === '2026-10-08' && params.to === to;
  });
  await waitFor(() => expect(requestedWindow('2026-10-14')).toBe(true));
  const weekly = screen.getByRole('button', { name: 'Weekly view', pressed: true });
  const daily = screen.getByRole('button', { name: 'Daily view', pressed: false });
  vi.mocked(client.get).mockClear();
  fireEvent.click(daily);
  expect(daily.getAttribute('aria-pressed')).toBe('true');
  expect(weekly.getAttribute('aria-pressed')).toBe('false');
  await waitFor(() => expect(requestedWindow('2026-10-08')).toBe(true));
  expect(client.post).not.toHaveBeenCalled();
});
it('waits for the branch date across a UTC year boundary before announcing or querying a workforce window', async () => {
  vi.setSystemTime(new Date('2026-12-31T20:00:00Z'));
  const branchClock={...context,businessDate:'2027-01-01'};
  let resolveClock!:()=>void;
  const clockResponse=new Promise<void>(resolve=>{resolveClock=resolve;});
  setup(<HrPage/>,[],()=>{
    const fallback=vi.mocked(client.get).getMockImplementation()!;
    vi.mocked(client.get).mockImplementation(async(path,config)=>{
      if(path!=='/hr/context')return fallback(path,config);
      const range=config?.params as {from?:string} | undefined;
      if(range?.from==='2026-12-31')await clockResponse;
      return {data:{data:branchClock}};
    });
  });
  await screen.findByText('Loading branch date…');
  expect(screen.queryByRole('group',{name:'Window length'})).toBeNull();
  expect(vi.mocked(client.get).mock.calls.every(([path])=>path==='/hr/context')).toBe(true);
  resolveClock();
  await screen.findByText('2027-01-01 to 2027-01-07 · Asia/Kolkata');
  fireEvent.click(screen.getByRole('button',{name:'Daily view'}));
  await screen.findByText('2027-01-01 · Asia/Kolkata');
  fireEvent.click(screen.getByRole('button',{name:'Weekly view'}));
  await screen.findByText('2027-01-01 to 2027-01-07 · Asia/Kolkata');
  expect(client.post).not.toHaveBeenCalled();
});
it('reports an unavailable branch date and lets an explicit retry establish it', async () => {
  setup(<HrPage/>,[],()=>vi.mocked(client.get).mockRejectedValueOnce(new Error('Synthetic clock failure')));
  expect((await screen.findByRole('alert')).textContent).toContain('The branch date is unavailable');
  expect(screen.queryByLabelText('Window starts')).toBeNull();
  expect(vi.mocked(client.get).mock.calls.every(([path])=>path==='/hr/context')).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Retry branch date'}));
  await screen.findByText('2026-10-08 to 2026-10-14 · Asia/Kolkata');
});
it('read-only HR keeps setup mutations absent',async()=>{setup(<HrPage/>,['hr_plus.read']);await screen.findByRole('heading',{name:'Selected-branch workforce overview'});expect(screen.queryByRole('button',{name:'Leave Types'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Shifts'}));expect(screen.queryByRole('button',{name:'Review'})).toBeNull();});
it('weekly pattern is an editable suggestion, not an automatic save',async()=>{setup(<ConfigurationForm kind="calendar" context={context} done={async()=>{}}/>);expect(client.put).not.toHaveBeenCalled();expect((screen.getByLabelText('Saturday') as HTMLInputElement).checked).toBe(false);fireEvent.click(screen.getByLabelText('Saturday'));fireEvent.change(screen.getByLabelText('Name',{exact:true}),{target:{value:'QA explicit calendar'}});fireEvent.click(screen.getByRole('button',{name:'Review'}));expect(client.put).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Save configuration'}));await waitFor(()=>expect(client.put).toHaveBeenCalledWith('/hr/calendar',{name:'QA explicit calendar',workingDays:[1,2,3,4,5,6]}));});
it('leave requires intentional confirmation and freezes the failed command/key for identical retry',async()=>{vi.mocked(client.post).mockRejectedValue(new Error('Temporary QA failure'));setup(<LeaveForm context={context} done={async()=>{}}/>);fireEvent.change(screen.getByLabelText('Leave type',{exact:true}),{target:{value:'type'}});fireEvent.change(screen.getByLabelText('Leave starts'),{target:{value:'2026-12-14'}});fireEvent.change(screen.getByLabelText('Leave ends'),{target:{value:'2026-12-15'}});fireEvent.change(screen.getByLabelText('Reason (avoid unnecessary medical information)'),{target:{value:'QA ordinary reason'}});fireEvent.click(screen.getByRole('button',{name:'Review request'}));expect(client.post).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Confirm submission'}));await screen.findByRole('button',{name:'Retry same confirmed request'});const first=vi.mocked(client.post).mock.calls[0];expect(first[1]).not.toHaveProperty('membershipId');fireEvent.click(screen.getByRole('button',{name:'Retry same confirmed request'}));await waitFor(()=>expect(client.post).toHaveBeenCalledTimes(2));expect(vi.mocked(client.post).mock.calls[1]).toEqual(first);});
it('schedule cannot save without explicit employee/template/date',()=>{setup(<ScheduleForm context={context} staff={[]} done={async()=>{}}/>);expect((screen.getByRole('button',{name:'Review'}) as HTMLButtonElement).disabled).toBe(true);expect(client.post).not.toHaveBeenCalled();expect((screen.getByLabelText('Schedule starts on') as HTMLInputElement).value).toBe('');});
it('successful HR request invalidates actual dashboard and report query families',async()=>{
  vi.mocked(client.post).mockResolvedValue({data:{data:{}}});const cache=setup(<HrPage/>);
  const keys=[['dashboardStats','qa','org','branch',[],entitlements],['report','qa','org','branch',[],entitlements,'hr-leave',{},1],['notifications','qa','org','branch','',JSON.stringify(entitlements),false,1,false,'']];
  const foreign=[['dashboardStats','qa','foreign-org','branch'],['report','qa','org','foreign-branch'],['notifications','other-account','org','branch']];
  for(const key of [...keys,...foreign])cache.setQueryData(key,{data:[]});
  await waitFor(()=>expect((screen.getByRole('button',{name:'Request leave'}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button',{name:'Request leave'}));
  fireEvent.change(screen.getByLabelText('Leave type',{exact:true}),{target:{value:'type'}});
  fireEvent.change(screen.getByLabelText('Leave starts'),{target:{value:'2026-12-14'}});
  fireEvent.change(screen.getByLabelText('Leave ends'),{target:{value:'2026-12-15'}});
  fireEvent.change(screen.getByLabelText('Reason (avoid unnecessary medical information)'),{target:{value:'QA ordinary reason'}});
  fireEvent.click(screen.getByRole('button',{name:'Review request'}));
  fireEvent.click(screen.getByRole('button',{name:'Confirm submission'}));
  await waitFor(()=>{for(const key of keys)expect(cache.getQueryState(key)?.isInvalidated).toBe(true);});
  for(const key of foreign)expect(cache.getQueryState(key)?.isInvalidated).toBe(false);
});
it('rejection requires bounded private note and expected version',async()=>{setup(<TransitionForm leave={{id:'leave',version:3,employee:'QA employee',start_date:'2026-12-14',end_date:'2026-12-15'} as Leave} action="rejected" done={async()=>{}}/>);const note=screen.getByLabelText('Reviewer note (private to authorized reviewers)') as HTMLTextAreaElement;expect(note.required).toBe(true);expect(note.maxLength).toBe(500);fireEvent.change(note,{target:{value:'QA review'}});fireEvent.click(screen.getByRole('button',{name:'Review'}));expect(client.post).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Confirm rejected'}));await waitFor(()=>expect(client.post).toHaveBeenCalledWith('/hr/leave/leave/review',expect.objectContaining({expectedVersion:3,status:'rejected',note:'QA review'})));});
