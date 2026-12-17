// Setup embeds this adapter in the consuming portal; module source stays immutable.
import React,{createContext,useContext,useEffect,useRef,useState}from'react';
import {AuthClient,registerAuthElements,type Profile,resolveApplication}from'./shared-authentication/index.ts';
import {AccountOverlay}from'./ui/AccountOverlay/AccountOverlay';
import toast from'react-hot-toast';
import config from'./authentication-config.json';
import {TopHeader} from './ui';
import type {TopHeaderProps} from './ui/TopHeader/TopHeader';
registerAuthElements();
export const authenticationApplication=resolveApplication(config.applications);
export const authentication=new AuthClient({apiBaseUrl:new URL(config.apiBaseUrl,location.origin).href,applicationId:authenticationApplication.applicationId});
const Context=createContext<{profile:Profile;reload:()=>Promise<void>}|null>(null);
export function useAuthentication(){const value=useContext(Context);if(!value)throw new Error('AuthenticationGate is required');return value}
function Control({tag,onComplete}:{tag:string;onComplete?:()=>void}){const ref=useRef<(HTMLElement & {client:AuthClient})|null>(null);useEffect(()=>{const element=ref.current;if(!element)return;element.client=authentication;const done=()=>onComplete?.();element.addEventListener('authenticated',done);element.addEventListener('clientselected',done);return()=>{element.removeEventListener('authenticated',done);element.removeEventListener('clientselected',done)}},[tag,onComplete]);return React.createElement(tag,{ref})}
export function AuthenticationGate({children}:{children:React.ReactNode}){
 const[session,setSession]=useState(authentication.session),[profile,setProfile]=useState<Profile|null>(null),[ready,setReady]=useState(false),[error,setError]=useState(''),[picker,setPicker]=useState(false);
 const reload=async()=>{setProfile(await authentication.profile())};
 useEffect(()=>{const changed=()=>{setSession(authentication.session);setReady(false);setProfile(null);setError('')};const failed=(event:Event)=>{const error=(event as CustomEvent<Error>).detail;setError(error.message)};authentication.addEventListener('session',changed);authentication.addEventListener('sessionerror',failed);return()=>{authentication.removeEventListener('session',changed);authentication.removeEventListener('sessionerror',failed)}},[]);
 useEffect(()=>{let active=true;if(!session)return;void(async()=>{try{
  const p=await authentication.profile();if(!active)return;setProfile(p);
  if(authentication.sessionIdentity().applicationId){setReady(true);return}
  const destinations=await authentication.destinationInfo();if(!active)return;
  if(!destinations||!Array.isArray(destinations.clients))throw new Error('Invalid client destinations');
  if(destinations.applications.length===1&&destinations.clients.length<=1){const app=destinations.applications[0];await authentication.selectDestination(app.applicationId,!app.hasAdminAccess?destinations.clients[0]?.clientId:undefined)}
  else setPicker(true);
 }catch(e){if(active)setError((e instanceof Error?e.message:'Authentication failed'))}})();return()=>{active=false}},[session]);
 if(!session)return <main className="shared-auth-entry">{error&&<p role="alert">{error}</p>}<Control tag="shared-auth-sign-in"/></main>;
 if(error)return <main role="alert"><p>{error}</p><button onClick={()=>void authentication.signOut().catch(e=>setError((e instanceof Error?e.message:'Authentication failed')))}>Sign out</button></main>;
 if(!ready)return <main className="shared-auth-entry">{picker?<><Control tag="shared-auth-client-selection"/></>:<p role="status">Loading your profile…</p>}</main>;
 if(!profile)return <p role="status">Loading your profile…</p>;
 return <Context.Provider value={{profile,reload}}>{children}</Context.Provider>;
}
export function AuthenticationAccountOverlay({isOpen,onClose}:{isOpen:boolean;onClose:()=>void}){
 const{profile,reload}=useAuthentication();const[keys,setKeys]=useState<{credentialId:string;friendlyCredentialName:string;createdAt:Date;lastUsedAt?:Date}[]>([]),[saving,setSaving]=useState(false);
 const loadKeys=async()=>setKeys((await authentication.passkeys()).map(k=>({credentialId:k.credentialId,friendlyCredentialName:k.friendlyName,createdAt:new Date(k.createdAt),lastUsedAt:k.lastUsedAt?new Date(k.lastUsedAt):undefined})));
 useEffect(()=>{if(isOpen)void loadKeys().catch(e=>toast.error((e instanceof Error?e.message:'Authentication failed')))},[isOpen]);
 const save=async(input:{firstName:string;lastName:string})=>{setSaving(true);try{await authentication.saveProfile(input.firstName,input.lastName);await reload()}finally{setSaving(false)}};
 const verify=(step:'verify-current'|'verify-new')=>async(code:string)=>{await authentication.verifyEmailChange(step,code);if(step==='verify-new')await reload();return true};
 return <AccountOverlay isOpen={isOpen} onClose={onClose} firstName={profile.firstName} lastName={profile.lastName} email={profile.email} initials={(profile.firstName[0]??'')+(profile.lastName[0]??'')}
  onSaveProfile={save} savingProfile={saving} onStartEmailChange={email=>authentication.startEmailChange(email)} onVerifyCurrentEmail={verify('verify-current')} onVerifyNewEmail={verify('verify-new')}
  onResendCurrentEmail={()=>authentication.verifyEmailChange('resend-current')} onResendNewEmail={()=>authentication.verifyEmailChange('resend-new')} passkeys={keys}
  onAddPasskey={()=>void authentication.registerPasskey('Passkey '+new Date().toISOString().slice(0,10)).then(loadKeys).catch(e=>toast.error((e instanceof Error?e.message:'Authentication failed')))}
  onRemovePasskey={id=>void authentication.removePasskey(id).then(loadKeys).catch(e=>toast.error((e instanceof Error?e.message:'Authentication failed')))}/>;
}

export function selectedApplication(){const selected=authentication.sessionIdentity().applicationId;const app=config.applications.find(app=>app.applicationId===selected);if(!app)throw new Error('Choose an application');return app}
export function AuthenticationTopHeader(props:TopHeaderProps){
 const[choices,setChoices]=useState<{value:string;label:string;applicationId:string;clientId?:string}[]>([]),[busy,setBusy]=useState(false);
 const identity=authentication.sessionIdentity(),value=JSON.stringify([identity.applicationId,identity.clientId??null]);
 useEffect(()=>{let active=true;void authentication.destinationInfo().then(destinations=>{const choices=destinations.applications.flatMap(app=>[{value:JSON.stringify([app.applicationId,null]),label:app.applicationName,applicationId:app.applicationId},...destinations.clients.map(company=>({value:JSON.stringify([app.applicationId,company.clientId]),label:app.applicationName+' — '+company.clientName,applicationId:app.applicationId,clientId:company.clientId}))]);if(active)setChoices(choices)}).catch(error=>toast.error(error.message));return()=>{active=false}},[]);
 return <div style={{position:'relative'}}><TopHeader {...props}/>{choices.length>1&&<label style={{position:'absolute',top:12,left:20}}>Application / company <select aria-label="Application and company" value={value} disabled={busy} onChange={event=>{const choice=choices.find(choice=>choice.value===event.target.value);if(!choice)return;setBusy(true);void authentication.selectDestination(choice.applicationId,choice.clientId).catch(error=>toast.error(error.message)).finally(()=>setBusy(false))}}>{choices.map(choice=><option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>}</div>;
}
