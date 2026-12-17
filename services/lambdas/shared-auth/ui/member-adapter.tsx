// Replaces the starter's in-memory users with canonical Auth memberships.
import{createContext,useContext,useState,useEffect,useCallback,type ReactNode}from'react';
import type{ClientUser}from'./UserPage';
import{authentication,selectedApplication}from'./AuthenticationGate';
import {Modal} from './ui/Modal/Modal';
import {SUPPORT_AUTHORIZATION_REASON_LABELS,supportAuthorization,type SupportAuthorization} from './shared-authentication/client';
interface Input{firstName:string;lastName:string;email:string;selectedRoles:string[]}
interface UsersState{users:ClientUser[];availableRoles:string[];loading:boolean;error:Error|null;refetch:()=>Promise<void>;createUser:(input:Input)=>Promise<void>;removeAccess:(sub:string)=>Promise<void>;updateRoles:(sub:string,roles:string[])=>Promise<void>;updateProfile:(sub:string,first:string,last:string)=>Promise<void>}
const Context=createContext<UsersState|null>(null);
export function AuthenticationUsersProvider({children,scope='auto',clientId:targetClientId,targetApplication}:{children:ReactNode;scope?:'auto'|'application'|'selected-client';clientId?:string;targetApplication?:{id:string;clientRoles:string[]}}){
 const[users,setUsers]=useState<ClientUser[]>([]),[loading,setLoading]=useState(false),[error,setError]=useState<Error|null>(null);
 const config=selectedApplication();const identity=authentication.sessionIdentity();const clientId=scope==='application'?targetClientId:identity.clientId;const supportRequired=scope==='application'&&!!targetClientId;
 if(supportRequired&&!targetApplication)throw new Error('Choose the target application before managing client access');
 if(scope==='selected-client'&&!clientId)throw new Error('Select a client before opening this portal');
 const refetch=useCallback(async()=>{setLoading(true);setError(null);try{const users=await authentication.users(clientId,supportRequired,targetApplication?.id);setUsers(users.map(u=>({id:u.sub,firstName:u.firstName,lastName:u.lastName,email:u.email,roles:u.roles,isSelf:u.sub===identity.sub})))}catch(e){setError(e instanceof Error?e:new Error('Failed to load users'));throw e}finally{setLoading(false)}},[clientId,identity.sub,supportRequired,targetApplication?.id]);
 useEffect(()=>{void refetch().catch(()=>{})},[refetch]);
 const[pending,setPending]=useState<{resolve:(value:SupportAuthorization)=>void;reject:(error:Error)=>void}|null>(null);
 const[reason,setReason]=useState(''),[authorizedBy,setAuthorizedBy]=useState(''),[reasonError,setReasonError]=useState('');
 const authorization=():Promise<SupportAuthorization|undefined>=>supportRequired?new Promise((resolve,reject)=>{setReason('');setAuthorizedBy('');setReasonError('');setPending({resolve,reject})}):Promise.resolve(undefined);
 const createUser=async(input:Input)=>{await authentication.grantUser({firstName:input.firstName,lastName:input.lastName,email:input.email,roles:input.selectedRoles},clientId,await authorization(),targetApplication?.id);await refetch()};
 const removeAccess=async(sub:string)=>{await authentication.removeUser(sub,clientId,await authorization(),targetApplication?.id);await refetch()};
 const updateRoles=async(sub:string,roles:string[])=>{await authentication.setUserRoles(sub,roles,clientId,await authorization(),targetApplication?.id);await refetch()};
 const updateProfile=async(sub:string,first:string,last:string)=>{await authentication.saveUserProfile(sub,first,last,clientId,supportRequired,targetApplication?.id,await authorization());await refetch()};
 return <Context.Provider value={{users,availableRoles:clientId?(targetApplication?.clientRoles??config.clientRoles):config.appRoles,loading,error,refetch,createUser,removeAccess,updateRoles,updateProfile}}>{children}{pending&&<Modal isOpen title="Support authorization" onClose={()=>{setPending(null);pending.reject(new Error('Support action cancelled'))}}><form onSubmit={event=>{event.preventDefault();try{const value=supportAuthorization(reason,authorizedBy);setPending(null);pending.resolve(value)}catch(error){setReasonError(error instanceof Error?error.message:'Invalid authorization')}}}>
 {reasonError&&<p role="alert">{reasonError}</p>}
 <label>Authorization reason<select value={reason} onChange={event=>setReason(event.target.value)} required><option value="">Select a reason</option>{Object.entries(SUPPORT_AUTHORIZATION_REASON_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
 {reason==='CLIENT_ADMIN_REQUEST'&&<label>Authorized by<input value={authorizedBy} onChange={event=>setAuthorizedBy(event.target.value)} required maxLength={120}/></label>}
 <button type="button" onClick={()=>{setPending(null);pending.reject(new Error('Support action cancelled'))}}>Cancel</button><button type="submit">Confirm</button>
 </form></Modal>}</Context.Provider>;
}
export function useCustomerUsers(){const data=useContext(Context);if(!data)throw new Error('Missing Authentication user provider');return data}
