import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isAxiosError } from 'axios';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useOrganizationData } from '../../hooks/useOrganizationData';
import { client } from '../../api/client';
import { getErrorMessage, isMutationRecoveryError } from '../../api/errors';
import { useAppStore } from '../../store/useAppStore';
import { Input } from '../../components/ui/Input';
import { OperationForm } from '../../components/ui/OperationForm';
import { BoundedDirectory } from '../../components/ui/BoundedDirectory';
import { StatusBadge } from '../../components/ui/WorkspacePrimitives';
import { useOperationalScope } from '../../hooks/useOperationalContext';
import { uncertainWrite, optionalEmailValid } from '../../utils/mutationOutcome';
import { RolePermissions, RolePermissionReview } from '../../components/forms/RolePermissions';
interface Profile {name:string;type:string;business_category:string;description:string;contact_email:string;contact_phone:string;address:string;website:string;legal_name:string;active_staff:number;active_branches:number;custom_roles:number;pending_invitations:number}
export interface Branch {id:string;name:string;code:string;timezone:string;status:'active'|'inactive';version:number;updated_at:string}
export interface Role {id:string;name:string;description:string;status:'active'|'archived';version:number;permissions:string[]}
interface Catalogue {key:string;label:string;description:string;category:string}
export interface RoleData {catalogue:Catalogue[];system:{name:string;permissions:string[]}[];custom:Role[]}

const validTimezone=(value:string)=>{try{new Intl.DateTimeFormat('en',{timeZone:value});return Boolean(value.trim());}catch{return false;}};
const validWebsite=(value:string)=>{if(!value)return true;try{return ['https:','http:'].includes(new URL(value).protocol);}catch{return false;}};
const uncertainSaveMessage = 'We couldn’t confirm whether this change was saved. Reload the workspace and check the record before trying again.';
const knownSaveConflicts = new Set([
  'Branch code already exists in this organization',
  'The last active branch cannot be deactivated',
  'Reassign staff before deactivating their last usable branch',
  'Organization staff capacity is not available',
  'Organization staff capacity exceeded',
  'Role name already exists',
  'You cannot edit your own effective role',
  'Reassign memberships and revoke pending invitations before archiving',
]);

function describeSaveError(error: unknown, versionConflictMessage?: string) {
  if (isMutationRecoveryError(error)) {
    return 'We couldn’t confirm whether this change was saved. If prompted, sign in again, then reload and check the record before trying again.';
  }
  if (uncertainWrite(error)) return uncertainSaveMessage;

  const response = isAxiosError<{ message?: unknown }>(error) ? error.response : undefined;
  const message = response?.data?.message;
  switch (response?.status) {
    case 400:
      return message === 'Choose a valid IANA timezone' ? message : 'Some details are invalid. Check the form and try again.';
    case 401:
      return 'Sign in again to change this workspace.';
    case 403:
      return 'You don’t have permission to make this change.';
    case 404:
      return 'This record is no longer available in this workspace.';
    case 409:
      if (versionConflictMessage && message === versionConflictMessage) return message;
      if (typeof message === 'string' && knownSaveConflicts.has(message)) return message;
      return 'This change conflicts with the current workspace state.';
    default:
      return 'This change could not be saved.';
  }
}

type Section = 'overview'|'branches'|'roles'|'audit'|'platform';
export default function OrganizationPage({section='overview'}:{section?:Section}) {
  const scope=useOperationalScope();
  return <OrganizationWorkspace key={JSON.stringify([scope,section,useAppStore(s=>s.isPlatformOperator)])} section={section}/>;
}
function OrganizationWorkspace({section}:{section:Section}) {
  const {user,isPlatformOperator,entitlements}=useAppStore(); const grants=user?.permissions??[];
  const [search,setSearch]=useState(''); const [page,setPage]=useState(1); const [category,setCategory]=useState(''); const [action,setAction]=useState(''); const [actor,setActor]=useState(''); const [from,setFrom]=useState(''); const [to,setTo]=useState('');
  const profile=useOrganizationData<Profile>('/organization',section==='overview');
  const branches=useOrganizationData<Branch[]>(`/branches?search=${encodeURIComponent(search)}`,section==='branches');
  const roles=useOrganizationData<RoleData>('/roles',section==='roles'||(section==='overview'&&grants.includes('roles.read')));
  const moduleRoles=roles.data?[...roles.data.system,...roles.data.custom.filter(r=>r.status==='active')]:[];
  const actors=useOrganizationData<{id:string;name:string}[]>('/audit/actors',section==='audit');
  const params=new URLSearchParams({page:String(page),...(category?{category}:{}),...(action?{action}:{}),...(actor?{actor}:{}),...(from?{from:new Date(from).toISOString()}:{}),...(to?{to:new Date(to).toISOString()}:{} )});
  const events=useOrganizationData<{id:string;actor:string;action:string;occurred_at:string}[]>(`/audit?${params}`,section==='audit');
  const directory=useOrganizationData<{id:string;name:string;type:string;plan:string;subscription_status:string;modules:string[];current_period_ends_at:string|null;active_staff:number;active_branches:number}[]>(`/platform/organizations?search=${encodeURIComponent(search)}&page=${page}`,section==='platform'&&isPlatformOperator);
  const platform=useOrganizationData<Record<string,string>>('/platform/overview',section==='platform'&&isPlatformOperator);
  const [branch,setBranch]=useState<Partial<Branch>|null>(null); const [role,setRole]=useState<Partial<Role>|null>(null); const [editing,setEditing]=useState<Profile|null>(null);
  const [roleBaseline,setRoleBaseline]=useState<Role|null>(null);
  const cache=useQueryClient();
  const save=useMutation({retry:false,mutationFn:async()=>{
    if(branch) {const body={name:branch.name,code:branch.code,timezone:branch.timezone,status:branch.status,...(branch.id?{version:branch.version}:{})};return branch.id?client.patch('/branches/'+branch.id,body):client.post('/branches',body);}
    if(role) {const body={name:role.name,description:role.description,permissions:role.permissions,...(role.id?{version:role.version,status:role.status}:{})};return role.id?client.patch('/roles/'+role.id,body):client.post('/roles',body);}
    if(editing) return client.put('/organization',{name:editing.name,type:editing.type,businessCategory:editing.business_category??'',description:editing.description??'',contactEmail:editing.contact_email??'',contactPhone:editing.contact_phone??'',address:editing.address??'',website:editing.website??''});
  },onSuccess:async()=>{await cache.invalidateQueries({queryKey:['organization-admin']});setBranch(null);setRole(null);setEditing(null);toast.success('Changes saved');}});
  const original=branch?.id?branches.data?.find(b=>b.id===branch.id):role?.id?roleBaseline:editing?profile.data:null;
  const draft=branch??role??editing;
  const versionConflictMessage = branch?.id ? 'Branch changed; reload before saving' : role?.id ? 'Role changed; reload before saving' : undefined;
  const saveErrorMessage = describeSaveError(save.error, versionConflictMessage);
  const dirty=original?JSON.stringify(original)!==JSON.stringify(draft):Boolean(branch?.name||branch?.code||role?.name||role?.description||role?.permissions?.length);
  const valid=Boolean(branch?branch.name?.trim()&&branch.code&&/^[a-z0-9_-]+$/.test(branch.code)&&validTimezone(branch.timezone??''):role?role.name?.trim()&&dirty&&(role.permissions??[]).every(key=>grants.includes(key)):editing?editing.name.trim()&&editing.type.trim()&&optionalEmailValid(editing.contact_email??'')&&validWebsite(editing.website??''):false)&&!uncertainWrite(save.error);
  const review=<section className="panel page-stack"><h3>{branch?'Review branch configuration':role?'Review replacement role':'Review operating profile'}</h3><p>{branch?`${branch.name} · ${branch.code} · ${branch.timezone} · ${branch.status}`:role?`${role.name} · ${role.status} · ${role.permissions?.length??0} permissions`:editing?.name}</p>{branch&&<p>Organization branch record. Deactivation retains history and may remove branch access. The last active branch and members without another usable assignment remain protected by the server.</p>}{role&&<><p>Custom permissions replace, never supplement, the system role. No subscription module or platform-operator privilege is granted. Assigned roles cannot be archived.</p><RolePermissionReview catalogue={roles.data?.catalogue??[]} original={roleBaseline?.permissions??[]} selected={role.permissions??[]}/></>}{editing&&<dl className="detail-facts">{(['type','business_category','description','contact_email','contact_phone','address','website'] as const).map(k=><div key={k}><dt>{k.replaceAll('_',' ')}</dt><dd>{editing[k]||'Not supplied'}</dd></div>)}</dl>}<p>Changes apply only to this organization; global identity and frozen commercial terms are unchanged.</p></section>;
  const branchActions=(b:Branch)=>grants.includes('branches.manage')?<button className="quiet-button" disabled={save.isPending||branches.isFetching||roles.isFetching||profile.isFetching||uncertainWrite(save.error)} onClick={()=>{save.reset();setBranch(b);}}>Edit {b.name}</button>:<span className="muted">Read-only</span>;
  const roleActions=(r:Role)=>grants.includes('roles.manage')?<button className="quiet-button" disabled={save.isPending||branches.isFetching||roles.isFetching||profile.isFetching||uncertainWrite(save.error)} onClick={()=>{save.reset();setRoleBaseline(structuredClone(r));setRole(structuredClone(r));}}>Edit {r.name}</button>:<span className="muted">Read-only</span>;
  const query=section==='overview'?profile:section==='branches'?branches:section==='roles'?roles:section==='audit'?events:directory;
  const title={overview:'Organization administration',branches:'Branches',roles:'Roles & permissions',audit:'Audit history',platform:'Platform Operations'}[section];
  return <div className="page-stack administration-workspace"><header className="page-heading"><div><h1>{title}</h1><p>{section==='platform'?'Operator-only oversight. No impersonation or credential access.':'Organization authority is separate from your personal identity and commercial subscription.'}</p></div>
    {section==='branches'&&grants.includes('branches.manage')&&<button className="action-link" disabled={save.isPending||branches.isFetching||roles.isFetching||profile.isFetching||uncertainWrite(save.error)} onClick={()=>{save.reset();setBranch({name:'',code:'',timezone:'Asia/Kolkata',status:'active'});}}>Create branch</button>}
    {section==='roles'&&grants.includes('roles.manage')&&<button className="action-link" disabled={save.isPending||branches.isFetching||roles.isFetching||profile.isFetching||uncertainWrite(save.error)} onClick={()=>{save.reset();setRoleBaseline(null);setRole({name:'',description:'',permissions:[],status:'active'});}}>Create role</button>}</header>
    {section!=='platform'&&<nav className="settings-tabs" aria-label="Organization sections">{[['/admin','General','organization.read'],['/branches','Branches','branches.read'],['/staff','Staff','staff.read'],['/roles','Roles','roles.read'],['/billing','Billing','billing.read'],['/audit','Audit','audit.read']].filter(([, ,p])=>grants.includes(p!)).map(([path,label])=><Link className="quiet-button" key={path} to={path!}>{label}</Link>)}</nav>}
    {(section==='branches'||section==='platform')&&<Input label={section==='branches'?'Search branches':'Search organizations'} value={search} maxLength={200} onChange={e=>{setSearch(e.target.value);setPage(1);}}/>}
    {!['branches','roles'].includes(section)&&query.isPending&&<p role="status">Loading…</p>}{!['branches','roles'].includes(section)&&query.isError&&<section className="panel" role="alert">{getErrorMessage(query.error,'Could not load this section.')} <button className="quiet-button" onClick={()=>void query.refetch()}>Retry</button></section>}
    {section==='platform'&&platform.data&&<section className="catalogue-grid">{Object.entries(platform.data).map(([key,count])=><article className="panel" key={key}><h2>{({organizations:'Organizations',active_subscriptions:'Active subscriptions',pending_requests:'Pending access requests',renewals_attention:'Renewals need attention',published_offers:'Published offers'} as Record<string,string>)[key]}</h2><strong>{count}</strong></article>)}</section>}
    {section==='platform'&&platform.isError&&<p role="alert">Platform overview unavailable. <button onClick={()=>void platform.refetch()}>Retry overview</button></p>}
    {section==='overview'&&profile.data&&<><div className="catalogue-grid">{[['Active staff',profile.data.active_staff],['Active branches',profile.data.active_branches],['Custom roles',profile.data.custom_roles],['Pending invitations',profile.data.pending_invitations]].filter(([,count])=>count!==undefined).map(([label,count])=><article className="panel record-card" key={label}><h2>{label}</h2><strong className="text-3xl">{count}</strong></article>)}</div>
      <section className="panel"><h2 className="font-semibold">Profile completeness</h2><p>{(['name','type','business_category','contact_email','contact_phone','address'] as const).filter(key=>Boolean(profile.data![key])).length} of 6 operating fields supplied · Not a business performance score</p><div className="record-actions">{[['/staff','Manage staff','staff.read'],['/branches','Manage branches','branches.read'],['/billing','View subscription','billing.read'],['/audit','Review audit','audit.read']].filter(([, ,p])=>grants.includes(p!)).map(([path,label])=><Link className="quiet-button" key={path} to={path!}>{label}</Link>)}</div></section>
      <section className="panel page-stack"><h2 className="font-semibold">Business profile</h2><h3>{profile.data.name}</h3><p>{profile.data.type} · {profile.data.business_category||'Category not supplied'}</p><dl className="detail-facts">{(['description','address','contact_email','contact_phone','website'] as const).map(key=><div key={key}><dt className="muted">{key.replaceAll('_',' ')}</dt><dd>{profile.data![key]||'Not supplied'}</dd></div>)}</dl>{profile.data.legal_name&&<p>Billing legal name: {profile.data.legal_name} (commercial agreement, read-only here)</p>}{grants.includes('organization.manage')&&<button className="quiet-button" disabled={save.isPending||branches.isFetching||roles.isFetching||profile.isFetching||uncertainWrite(save.error)} onClick={()=>{save.reset();setEditing(profile.data!);}}>Edit business profile</button>}</section>
      <section className="panel page-stack"><h2 className="font-semibold">Modules & access</h2><p>Customers and Services are CORE. Permission does not purchase or activate a module.</p>{grants.includes('roles.read')&&roles.isError&&<p role="alert">Role access summary unavailable. <button onClick={()=>void roles.refetch()}>Retry role summary</button></p>}{['queue','attendance','ledger','inventory','crm','purchasing','hr_plus'].map(module=><div key={module}><strong className="capitalize">{module==='hr_plus'?'HR Plus':module==='ledger'?'Customer dues':module==='crm'?'CRM & Follow-ups':module==='purchasing'?'Suppliers & Purchasing':module}</strong><p className="muted">{module==='purchasing'&&<>Orders require Inventory read; receiving requires independently granted Inventory manage and both modules. No automatic grant. </>}{module==='hr_plus'&&<>Leave/scheduling work independently of Attendance; Attendance is not included or automatically granted. </>}Subscription: {entitlements?.modules.some(m=>m.key===module&&m.enabled)?'Enabled':'Not enabled'} · Your view: {grants.includes(module+'.read')?'Allowed':'Denied'} · Your manage: {grants.includes(module+'.manage')?'Allowed':'Denied'}</p>{moduleRoles.length>0&&<details><summary>Role access</summary><ul>{moduleRoles.map(r=><li key={r.name}>{r.name} · View: {r.permissions.includes(module+'.read')?'Allowed':'Denied'} · Manage: {r.permissions.includes(module+'.manage')?'Allowed':'Denied'}</li>)}</ul></details>}</div>)}</section></>}
    {section==='branches'&&<BoundedDirectory title="Organization branches" description="Server search and code ordering. At most 200 matching branches are returned; this is not a complete-count or globally sortable directory." rows={branches.data??[]} loading={branches.isPending} error={branches.isError?getErrorMessage(branches.error,'Branches unavailable.'):undefined} retry={()=>void branches.refetch()} empty="No matching branches." columns={[{header:'Branch',accessor:'name',cell:({row:b})=><h2>{b.name}</h2>},{header:'Code / lifecycle',accessor:'status',cell:({row:b})=><p>{b.code} · {b.status}</p>},{header:'Branch timezone',accessor:'timezone'},{header:'Actions',accessor:'id',cell:({row:b})=>branchActions(b)}]} card={b=><article className="panel record-card"><h2>{b.name}</h2><p>{b.code} · {b.status}</p><p>{b.timezone}</p>{branchActions(b)}</article>}/>}
    {section==='roles'&&<><section className="panel page-stack"><h2 className="font-semibold">System roles · read-only</h2><p>Custom roles replace these permissions. Roles never purchase modules or grant platform access.</p>{roles.data?.system.map(r=><details key={r.name}><summary className="capitalize">{r.name} · {r.permissions.length} permissions</summary><ul>{r.permissions.map(p=><li key={p}>{roles.data?.catalogue.find(c=>c.key===p)?.label??p}</li>)}</ul></details>)}</section>{!grants.includes('roles.manage')&&<p>Read-only role catalogue.</p>}<BoundedDirectory title="Organization replacement roles" description="Canonical organization role configuration, in server name order. No local global sort or subscription grant." empty="No custom roles yet." rows={roles.data?.custom??[]} loading={roles.isPending} error={roles.isError?getErrorMessage(roles.error,'Roles unavailable.'):undefined} retry={()=>void roles.refetch()} columns={[{header:'Role',accessor:'name',cell:({row:r})=><h2>{r.name}</h2>},{header:'Description',accessor:'description'},{header:'Lifecycle / permissions',accessor:'status',cell:({row:r})=><p>{r.status} · {r.permissions.length} permissions</p>},{header:'Actions',accessor:'id',cell:({row:r})=>roleActions(r)}]} card={r=><article className="panel record-card"><h2>{r.name}</h2><p>{r.description}</p><StatusBadge tone={r.status==='active'?'success':'neutral'}>{r.status} · {r.permissions.length} permissions</StatusBadge>{roleActions(r)}</article>}/></>}
    {section==='audit'&&<><section className="panel catalogue-grid"><Input label="From" type="datetime-local" value={from} onChange={e=>{setFrom(e.target.value);setPage(1);}}/><Input label="To" type="datetime-local" value={to} onChange={e=>{setTo(e.target.value);setPage(1);}}/><Input label="Action" value={action} onChange={e=>{setAction(e.target.value);setPage(1);}}/><Input label="Category" value={category} onChange={e=>{setCategory(e.target.value);setPage(1);}}/>{actors.data&&<label>Actor<select className="w-full rounded-lg border p-3" value={actor} onChange={e=>{setActor(e.target.value);setPage(1);}}><option value="">All actors</option>{actors.data.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}</section><section className="panel page-stack">{events.data?.length===0&&<p>No matching audit events.</p>}{events.data?.map(e=><article key={e.id}><strong>{e.action.replaceAll('.',' · ')}</strong><p className="muted">{e.actor} · {new Date(e.occurred_at).toLocaleString()}</p></article>)}</section></>}
    {section==='platform'&&<><div className="record-actions"><Link className="quiet-button" to="/commercial/requests">Commercial Intake</Link><Link className="quiet-button" to="/commercial/renewals">Renewals</Link><Link className="quiet-button" to="/corporate">Corporate HQ</Link></div><div className="catalogue-grid">{directory.data?.length===0&&<p>No matching organizations.</p>}{directory.data?.map(o=><article className="panel record-card" key={o.id}><h2>{o.name}</h2><p>{o.type} · {o.plan??'No plan'}</p><p>{o.subscription_status??'No subscription'}</p><p>Enabled modules: {o.modules?.join(', ')||'None'}</p><p className="muted">Period ends: {o.current_period_ends_at?new Date(o.current_period_ends_at).toLocaleString():'Not specified'}</p><p className="muted">{o.active_staff} active members · {o.active_branches} active branches</p></article>)}</div></>}
    {(section==='audit'||section==='platform')&&<div className="record-actions"><button className="quiet-button" disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page}</span><button className="quiet-button" disabled={(section==='audit'?events.data:directory.data)?.length!==50} onClick={()=>setPage(p=>p+1)}>Next</button></div>}
    {uncertainWrite(save.error)&&!draft&&<p role="alert">{saveErrorMessage} <button className="quiet-button" onClick={()=>window.location.reload()}>Reload authoritative workspace</button></p>}
    {section==='branches'&&!grants.includes('branches.manage')&&<p className="muted">Read-only branch configuration. Management requires separate server authority.</p>}
    <OperationForm open={Boolean(draft)} onClose={()=>{setBranch(null);setRole(null);setEditing(null);}} title={branch?'Branch details':role?'Role editor':'Business profile'} dirty={dirty} valid={valid} busy={save.isPending} error={save.error} errorMessage={saveErrorMessage} retryAdvice="" review={review} confirmLabel="Save changes" onConfirm={()=>save.mutate()}><div className="page-stack">
      {branch&&<><Input maxLength={200} label="Branch name" value={branch.name??''} onChange={e=>setBranch({...branch,name:e.target.value})}/><Input maxLength={64} label="Branch code" value={branch.code??''} onChange={e=>setBranch({...branch,code:e.target.value})}/><Input maxLength={100} label="IANA timezone" value={branch.timezone??''} onChange={e=>setBranch({...branch,timezone:e.target.value})}/><label className="flex gap-2"><input type="checkbox" checked={branch.status==='active'} onChange={e=>setBranch({...branch,status:e.target.checked?'active':'inactive'})}/>Active branch</label></>}
      {role&&<><Input maxLength={100} label="Role name" value={role.name??''} onChange={e=>setRole({...role,name:e.target.value})}/><Input maxLength={500} label="Role description" value={role.description??''} onChange={e=>setRole({...role,description:e.target.value})}/>{role.id&&<label className="flex gap-2"><input type="checkbox" checked={role.status==='archived'} onChange={e=>setRole({...role,status:e.target.checked?'archived':'active'})}/>Archive role</label>}<RolePermissions catalogue={roles.data?.catalogue??[]} original={roleBaseline?.permissions??[]} selected={role.permissions??[]} grants={grants} onChange={permissions=>setRole({...role,permissions})}/></>}
      {editing&&([['name','Organization name'],['type','Business type'],['business_category','Business category'],['description','Description'],['contact_email','Contact email'],['contact_phone','Contact phone'],['address','Business address'],['website','Website']] as const).map(([key,label])=><Input key={key} maxLength={{name:200,type:100,business_category:100,description:1000,contact_email:254,contact_phone:32,address:500,website:254}[key]} label={label} value={editing[key]??''} onChange={e=>setEditing({...editing,[key]:e.target.value})}/>)}
    </div></OperationForm></div>;
}
