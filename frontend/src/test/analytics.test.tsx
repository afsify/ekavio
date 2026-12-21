import { describe,it,expect,vi,afterEach } from 'vitest';
import { render,screen,fireEvent,cleanup,waitFor,act } from '@testing-library/react';
import { QueryClient,QueryClientProvider,focusManager } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { arrangeWidgets,exactRupees,groupedCount,groupedRupees,notificationPath,saveCsv } from '../components/analytics/contracts';
import { NotificationBell } from '../components/analytics/NotificationBell';
import NotificationPreferences from '../pages/Notifications/NotificationPreferences';
import Dashboard from '../pages/Dashboard';
import { client } from '../api/client';
import { useAppStore } from '../store/useAppStore';
vi.mock('../api/client',()=>({client:{get:vi.fn(),put:vi.fn()}}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
const wrap=(child:React.ReactNode)=>render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter>{child}</MemoryRouter></QueryClientProvider>);
describe('analytics presentation contracts',()=>{
 it('updates notification checkbox synchronously while persistence is pending',async()=>{let finish!:(value:unknown)=>void;vi.mocked(client.get).mockResolvedValue({data:{data:{organizationChanges:true}}});vi.mocked(client.put).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}) as never);wrap(<NotificationPreferences/>);const checkbox=await screen.findByRole('checkbox',{name:'Organization changes'}) as HTMLInputElement;fireEvent.click(checkbox);expect(checkbox.checked).toBe(false);await waitFor(()=>expect(client.put).toHaveBeenCalledOnce());vi.mocked(client.get).mockResolvedValue({data:{data:{organizationChanges:false}}});finish({data:{}});await waitFor(()=>expect(checkbox.disabled).toBe(false));expect(checkbox.checked).toBe(false);});
 it('updates dashboard visibility synchronously while layout persistence is pending',async()=>{useAppStore.setState({user:{id:'qa',permissions:['services.read']} as never,activeTenantId:'qa',activeBranchId:'main',entitlements:null});let finish!:(value:unknown)=>void;const data={widgets:[{key:'services',label:'Available services',value:'1',description:'Test',path:'/services'}],layout:{order:[],hidden:[],version:0},timezone:'Asia/Kolkata',businessDate:'2026-10-07'};vi.mocked(client.get).mockResolvedValue({data:{data}});vi.mocked(client.put).mockImplementation(()=>new Promise(resolve=>{finish=resolve;}) as never);wrap(<Dashboard/>);await screen.findByRole('heading',{name:'Available services'});fireEvent.click(screen.getByRole('button',{name:'Customize dashboard'}));const checkbox=screen.getByRole('checkbox',{name:'Available services'}) as HTMLInputElement;fireEvent.click(checkbox);expect(checkbox.checked).toBe(false);expect(screen.queryByRole('heading',{name:'Available services'})).toBeNull();await waitFor(()=>expect(client.put).toHaveBeenCalledOnce());vi.mocked(client.get).mockResolvedValue({data:{data:{...data,layout:{order:['services'],hidden:['services'],version:1}}}});finish({data:{}});await waitFor(()=>expect(checkbox.disabled).toBe(false));expect(checkbox.checked).toBe(false);});
 it('layout filters to actual server widgets and applies hide/order without authority',()=>{const widgets=['customers','services'].map(key=>({key,label:key,value:'1',description:'Test',path:'/'+key}));expect(arrangeWidgets(widgets,['inventory','services','customers'],['customers']).map(w=>w.key)).toEqual(['services']);});
 it('groups Indian digits on exact strings for display',()=>{expect(groupedCount('1284')).toBe('1,284');expect(groupedCount('12345678')).toBe('1,23,45,678');expect(groupedCount('999')).toBe('999');expect(groupedCount('n/a')).toBe('n/a');expect(groupedRupees('1245050')).toBe('₹12,450.50');expect(groupedRupees('900719925474099399')).toBe('₹9,00,71,99,25,47,40,993.99');expect(groupedRupees('-101')).toBe('-₹1.01');expect(groupedRupees('5')).toBe('₹0.05');});
 it('formats exact signed integer INR without floating point',()=>{expect(exactRupees('900719925474099399')).toBe('₹9007199254740993.99');expect(exactRupees('-101')).toBe('-₹1.01');});
 it('deep links use a closed mapping, never arbitrary supplied URLs',()=>{expect(notificationPath('settings')).toBe('/settings');expect(notificationPath('https://evil.invalid')).toBeNull();});
 it('downloads server CSV and revokes the temporary object URL',()=>{vi.useFakeTimers();const create=vi.fn(()=> 'blob:test'),revoke=vi.fn(),click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});vi.stubGlobal('URL',class extends URL {static createObjectURL=create;static revokeObjectURL=revoke;});saveCsv(new Blob(['safe']),'customers');expect(click).toHaveBeenCalledOnce();vi.runAllTimers();expect(revoke).toHaveBeenCalledWith('blob:test');click.mockRestore();vi.unstubAllGlobals();vi.useRealTimers();});
 it('shows unread count, recent text and empty center link without exposing identifiers',async()=>{useAppStore.setState({user:{id:'qa',permissions:[]} as never,activeTenantId:'qa'});vi.mocked(client.get).mockResolvedValue({data:{data:{rows:[],unread:2,total:2,page:1,limit:25}}});wrap(<NotificationBell/>);await waitFor(()=>expect(screen.getByRole('button',{name:'Notifications, 2 unread'})).toBeTruthy());fireEvent.click(screen.getByRole('button',{name:'Notifications, 2 unread'}));expect(screen.getByText("You're all caught up.")).toBeTruthy();expect(screen.getByRole('link',{name:'View all'}).getAttribute('href')).toBe('/notifications');});
 it('polls a closed bell less often and refreshes stale data when opened', async () => {
  vi.useFakeTimers();
  focusManager.setFocused(true);
  try {
   useAppStore.setState({user:{id:'qa',permissions:[]} as never,activeTenantId:'qa'});
   vi.mocked(client.get).mockResolvedValue({data:{data:{rows:[],unread:2,total:2,page:1,limit:25}}});
   wrap(<NotificationBell/>);
   await act(() => vi.advanceTimersByTimeAsync(5));
   expect(client.get).toHaveBeenCalledTimes(1);
   await act(() => vi.advanceTimersByTimeAsync(90_000));
   expect(client.get).toHaveBeenCalledTimes(1);
   fireEvent.click(screen.getByRole('button',{name:'Notifications, 2 unread'}));
   await act(() => vi.advanceTimersByTimeAsync(5));
   expect(client.get).toHaveBeenCalledTimes(2);
   expect(screen.getByRole('region',{name:'Recent notifications'})).toBeTruthy();
   await act(() => vi.advanceTimersByTimeAsync(60_000));
   expect(client.get).toHaveBeenCalledTimes(3);
   fireEvent.click(screen.getByRole('button',{name:'Close notifications'}));
   await act(() => vi.advanceTimersByTimeAsync(90_000));
   expect(client.get).toHaveBeenCalledTimes(3);
   await act(() => vi.advanceTimersByTimeAsync(31_000));
   expect(client.get).toHaveBeenCalledTimes(4);
  } finally {
   cleanup();
   focusManager.setFocused(undefined);
   vi.useRealTimers();
  }
 });
 it('saves only narrow notification preference, never client-selected recipient',async()=>{vi.mocked(client.get).mockResolvedValue({data:{data:{organizationChanges:true}}});vi.mocked(client.put).mockResolvedValue({data:{}});wrap(<NotificationPreferences/>);const checkbox=await screen.findByRole('checkbox',{name:'Organization changes'});fireEvent.click(checkbox);await waitFor(()=>expect(client.put).toHaveBeenCalledWith('/notifications/preferences',{organizationChanges:false}));});
});
