export class AuthenticationError extends Error {constructor(message:string,readonly status:number){super(message)}}
export interface Tokens {accessToken:string;idToken:string;refreshToken:string;expiresIn:number}
export interface Profile {firstName:string;lastName:string;email:string}
export interface Passkey {credentialId:string;friendlyName:string;createdAt:string;lastUsedAt?:string}
export interface UserRecord extends Profile {sub:string;roles:string[]}
export interface NewUser extends Profile {roles:string[]}
export const SUPPORT_AUTHORIZATION_REASON_LABELS = {
 CLIENT_ADMIN_REQUEST:'Client administrator request', INITIAL_ACCOUNT_SETUP:'Initial account setup', ACCOUNT_RECOVERY:'Account recovery', SECURITY_RESPONSE:'Security response'
} as const;
export type SupportAuthorizationReason = keyof typeof SUPPORT_AUTHORIZATION_REASON_LABELS;
export interface SupportAuthorization {authorizationReason:SupportAuthorizationReason;authorizedBy?:string}
export function supportAuthorization(reason:string,authorizedBy:string):SupportAuthorization {
 if(!Object.hasOwn(SUPPORT_AUTHORIZATION_REASON_LABELS,reason))throw new Error('Select an authorization reason.');
 const name=authorizedBy.trim();if(reason==='CLIENT_ADMIN_REQUEST'&&!name)throw new Error('Enter the name or title of the person who authorized this request.');
 if(name&&(name.length>120||!/^[\p{L}\p{M}][\p{L}\p{M} .,'’()&/-]*$/u.test(name)))throw new Error('Enter the name or title of the person who authorized this request.');
 return {authorizationReason:reason as SupportAuthorizationReason,...(name?{authorizedBy:name}:{})};
}
export interface Destination {clientId:string;clientName:string}
export interface ApplicationDestination {applicationId:string;applicationName:string;hasAdminAccess:boolean}
export interface Challenge {kind:'emailCode'|'passkey';session:string;email?:string;challengeId?:string;options?:Record<string,unknown>}
export interface Config {apiBaseUrl:string;applicationId:string}
export interface LoginBranding {displayName:string;logoUrl:string|null;badgeLight:string|null;badgeDark:string|null;primaryColor:string;termsUrl:string|null}
export interface Brand {applicationId:string;vendor:string;apexDomain:string;loginBranding:LoginBranding}
export function resolveApplication<T extends {apexDomain:string;origins?:string[];portalClientName?:string}>(applications:T[],hostname=location.hostname):T {
 let matches=applications.filter(app=>hostname===app.apexDomain||hostname.endsWith('.'+app.apexDomain));
 if(matches.length>1)matches=matches.filter(app=>app.origins?.some(origin=>new URL(origin).hostname===hostname));
 const portals=new Set(matches.map(app=>app.portalClientName??app.apexDomain));
 if(!matches.length||portals.size!==1)throw new Error('Unknown or ambiguous portal brand');return matches[0]!;
}
function record(value:unknown):Record<string,unknown>{if(typeof value!=='object'||value===null||Array.isArray(value))throw new Error('Invalid authentication response');return value as Record<string,unknown>}
function string(v:unknown):string{if(typeof v!=='string')throw new Error('Invalid authentication response');return v}
function tokens(v:unknown):Tokens {const r=record(v);if(typeof r.expiresIn!=='number'||!Number.isFinite(r.expiresIn)||r.expiresIn<=0)throw new Error('Invalid token lifetime');return {accessToken:string(r.accessToken),idToken:string(r.idToken),refreshToken:string(r.refreshToken),expiresIn:r.expiresIn}}
function bytes(v:string):ArrayBuffer {const s=atob(v.replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(s,c=>c.charCodeAt(0)).buffer}
function encoded(buffer:ArrayBuffer):string{return btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
function transports(v:unknown):AuthenticatorTransport[]|undefined {
 if(v===undefined)return undefined;if(!Array.isArray(v))throw new Error('Invalid passkey transports');
 return v.map(t=>{switch(t){case 'ble':case 'hybrid':case 'internal':case 'nfc':case 'smart-card':case 'usb':return t;default:throw new Error('Invalid passkey transport')}});
}
function creation(v:unknown):PublicKeyCredentialCreationOptions {
 const r=record(v),rp=record(r.rp),user=record(r.user);if(!Array.isArray(r.pubKeyCredParams))throw new Error('Invalid passkey algorithms');
 const exclude=Array.isArray(r.excludeCredentials)?r.excludeCredentials.map(v=>{const c=record(v);return {type:'public-key' as const,id:bytes(string(c.id)),transports:transports(c.transports)}}):[];
 return {challenge:bytes(string(r.challenge)),rp:{id:string(rp.id),name:string(rp.name)},user:{id:bytes(string(user.id)),name:string(user.name),displayName:string(user.displayName)},
  pubKeyCredParams:r.pubKeyCredParams.map(v=>{const p=record(v);if(p.type!=='public-key'||typeof p.alg!=='number')throw new Error('Invalid passkey algorithm');return {type:'public-key',alg:p.alg}}),
  timeout:60000,attestation:'none',authenticatorSelection:{residentKey:'preferred',userVerification:'required'},excludeCredentials:exclude};
}
function requestOptions(v:unknown):PublicKeyCredentialRequestOptions {
 const r=record(v);return {challenge:bytes(string(r.challenge)),rpId:string(r.rpId),timeout:60000,userVerification:'required',
  allowCredentials:Array.isArray(r.allowCredentials)?r.allowCredentials.map(v=>{const c=record(v);return {id:bytes(string(c.id)),type:'public-key' as const,transports:transports(c.transports)}}):undefined};
}
async function assertion(options:unknown):Promise<Record<string,unknown>> {
 const c=await navigator.credentials.get({publicKey:requestOptions(options)});
 if(!(c instanceof PublicKeyCredential)||!(c.response instanceof AuthenticatorAssertionResponse))throw new Error('Passkey sign-in was cancelled');
 return {id:c.id,rawId:encoded(c.rawId),type:'public-key',response:{authenticatorData:encoded(c.response.authenticatorData),clientDataJSON:encoded(c.response.clientDataJSON),signature:encoded(c.response.signature),...(c.response.userHandle?{userHandle:encoded(c.response.userHandle)}:{})},clientExtensionResults:c.getClientExtensionResults()};
}
/** Session state stays in the consuming application. No external Auth portal. */
export class AuthClient extends EventTarget {
 readonly config:Config;private currentSession:Tokens|null=null;private expiresAt=0;private refreshing:Promise<void>|null=null;private username='';private challenge:Challenge|null=null;
 get session():Tokens|null{return this.currentSession}
 set session(value:Tokens|null){this.currentSession=value;this.expiresAt=value?Date.now()+value.expiresIn*1000:0}
 private sessionError(error:unknown){this.dispatchEvent(new CustomEvent('sessionerror',{detail:error instanceof Error?error:new Error('Authentication failed')}))}
 private async fresh(){if(this.session&&this.expiresAt-Date.now()<30000)await this.refresh()}
 constructor(config:Config){super();const u=new URL(config.apiBaseUrl,location.origin);if(u.origin!==location.origin&&u.protocol!=='https:')throw new Error('HTTPS API required');this.config={...config,apiBaseUrl:u.href}}
 async call(path:string,method='GET',body?:unknown):Promise<unknown>{
  if(!['/auth/brand','/auth/start','/auth/answer','/auth/refresh','/auth/store-exchange-code','/auth/token-exchange'].includes(path)&&!path.startsWith('/auth/passkey/discover/'))await this.fresh();
  const headers:Record<string,string>={'content-type':'application/json','x-auth-application':this.config.applicationId};if(this.session)headers.authorization=`Bearer ${this.session.accessToken}`;
  const r=await fetch(new URL(path,this.config.apiBaseUrl),{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store'});
  const value:unknown=await r.json();if(!r.ok){const message=record(value).error;throw new AuthenticationError(typeof message==='string'?message:`Authentication failed (${r.status})`,r.status)}return value;
 }
 private step(value:unknown):Challenge|null {
  const r=record(value);if(r.tokens){this.session=tokens(r.tokens);this.challenge=null;this.dispatchEvent(new Event('session'));return null}
  const c=record(r.challenge);const kind=string(c.kind);if(kind!=='emailCode'&&kind!=='passkey')throw new Error('Unknown authentication challenge');
  this.challenge={kind,session:string(c.session),...(c.email===undefined?{}:{email:string(c.email)}),...(c.challengeId===undefined?{}:{challengeId:string(c.challengeId)}),...(c.options===undefined?{}:{options:record(c.options)})};return this.challenge;
 }
 async brand():Promise<Brand>{const r=record(await this.call('/auth/brand','POST',{})),b=record(r.loginBranding);const optional=(v:unknown)=>v===null?null:string(v);return {applicationId:string(r.applicationId),vendor:string(r.vendor),apexDomain:string(r.apexDomain),loginBranding:{displayName:string(b.displayName),logoUrl:optional(b.logoUrl),badgeLight:optional(b.badgeLight),badgeDark:optional(b.badgeDark),primaryColor:string(b.primaryColor),termsUrl:optional(b.termsUrl)}}}
 async moveToBrand(destination:string):Promise<void>{const target=new URL(destination);if(target.protocol!=='https:'||target.username||target.password)throw new Error('Invalid brand destination');await this.signOut();location.assign(target.href)}
 async signIn(email:string):Promise<Challenge|null>{const r=record(await this.call('/auth/start','POST',{email}));this.username=string(r.username);return this.step(r.step)}
 async answerCode(code:string):Promise<Challenge|null>{if(!this.challenge)throw new Error('Start sign-in first');return this.step(await this.call('/auth/answer','POST',{username:this.username,session:this.challenge.session,answer:{kind:'emailCode',code}}))}
 async useEmailCode():Promise<Challenge|null>{if(!this.challenge)throw new Error('Start sign-in first');return this.step(await this.call('/auth/answer','POST',{username:this.username,session:this.challenge.session,answer:{kind:'useEmailCode'}}))}
 async answerPasskey():Promise<Challenge|null>{const c=this.challenge;if(!c?.options)throw new Error('No passkey challenge');const credential=await assertion(c.options);return this.step(await this.call('/auth/answer','POST',{username:this.username,session:c.session,answer:{kind:'passkey',credential}}))}
 async discoverSignIn():Promise<Challenge|null>{
  const begin=record(await this.call('/auth/passkey/discover/begin','POST',{}));const credential=await assertion(begin.options);
  const identity=record(await this.call('/auth/passkey/discover/resolve-identity','POST',{challengeId:string(begin.challengeId),credentialId:string(credential.id)}));
  await this.signIn(string(identity.email));if(!this.challenge)throw new Error('Missing Cognito challenge');
  return this.step(await this.call('/auth/answer','POST',{username:this.username,session:this.challenge.session,answer:{kind:'passkey',credential,discoverableChallengeId:string(begin.challengeId)}}));
 }
 async refresh():Promise<void>{
  if(this.refreshing)return this.refreshing;const previous=this.session;if(!previous)throw new Error('Sign in first');
  this.refreshing=(async()=>{try{const result=await this.call('/auth/refresh','POST',{refreshToken:previous.refreshToken,idToken:previous.idToken});if(this.session===previous)this.step(result)}catch(error){if(error instanceof AuthenticationError&&error.status===401){this.session=null;this.dispatchEvent(new Event('session'))}this.sessionError(error);throw error}})();
  try{await this.refreshing}finally{this.refreshing=null}
 }
 async signOut():Promise<void>{let failure:unknown;try{await this.call('/auth/sign-out','POST',{})}catch(error){failure=error}finally{this.session=null;this.dispatchEvent(new Event('session'))}if(failure){this.sessionError(failure);throw failure}}
 async profile():Promise<Profile>{const p=record(await this.call('/auth/profile'));return {firstName:string(p.firstName),lastName:string(p.lastName),email:string(p.email)}}
 async saveProfile(firstName:string,lastName:string):Promise<void>{await this.call('/auth/profile','PUT',{firstName,lastName})}
 async startEmailChange(newEmail:string):Promise<void>{await this.call('/auth/start-email-change','POST',{newEmail})}
 async verifyEmailChange(step:'verify-current'|'verify-new'|'resend-current'|'resend-new',code?:string):Promise<void>{await this.call('/auth/verify-email-change','POST',{step,...(code===undefined?{}:{code})})}
 async passkeys():Promise<Passkey[]>{const r=record(await this.call('/auth/passkey/list'));if(!Array.isArray(r.passkeys))throw new Error('Invalid passkey list');return r.passkeys.map(v=>{const p=record(v);return {credentialId:string(p.credentialId),friendlyName:string(p.friendlyName),createdAt:string(p.createdAt),...(p.lastUsedAt===undefined?{}:{lastUsedAt:string(p.lastUsedAt)})}})}
 async registerPasskey(friendlyName:string):Promise<void>{
  const r=record(await this.call('/auth/passkey/register/begin','POST',{friendlyName}));const c=await navigator.credentials.create({publicKey:creation(r.options)});
  if(!(c instanceof PublicKeyCredential)||!(c.response instanceof AuthenticatorAttestationResponse))throw new Error('Passkey registration was cancelled');
  const credential={id:c.id,rawId:encoded(c.rawId),type:'public-key',response:{clientDataJSON:encoded(c.response.clientDataJSON),attestationObject:encoded(c.response.attestationObject),transports:c.response.getTransports()},clientExtensionResults:c.getClientExtensionResults()};
  await this.call('/auth/passkey/register/complete','POST',{challengeId:string(r.challengeId),credential,friendlyName});
 }
 async removePasskey(credentialId:string):Promise<void>{await this.call(`/auth/passkey/${encodeURIComponent(credentialId)}`,'DELETE')}
 async destinationInfo():Promise<{clients:Destination[];applications:ApplicationDestination[];hasAdminAccess:boolean}>{const r=record(await this.call('/auth/destinations'));if(!Array.isArray(r.clients)||!Array.isArray(r.applications)||typeof r.hasAdminAccess!=='boolean')throw new Error('Invalid portal destinations');return {clients:r.clients.map(v=>{const c=record(v);return {clientId:string(c.clientId),clientName:string(c.clientName)}}),applications:r.applications.map(v=>{const a=record(v);if(typeof a.hasAdminAccess!=='boolean')throw new Error('Invalid application capability');return {applicationId:string(a.applicationId),applicationName:string(a.applicationName),hasAdminAccess:a.hasAdminAccess}}),hasAdminAccess:r.hasAdminAccess}}
 async destinations():Promise<Destination[]>{return (await this.destinationInfo()).clients}
 sessionIdentity():{sub:string;clientId?:string;applicationId?:string;vendor?:string}{const part=this.session?.idToken.split('.')[1];if(!part)throw new Error('Sign in first');const c=record(JSON.parse(new TextDecoder().decode(bytes(part))));return {sub:string(c.sub),...(c['custom:applicationId']===undefined?{}:{applicationId:string(c['custom:applicationId'])}),...(c['custom:vendor']===undefined?{}:{vendor:string(c['custom:vendor'])}),...(c['custom:clientId']===undefined?{}:{clientId:string(c['custom:clientId'])})}}
 private memberPath(clientId?:string,applicationAdmin=false):string{if(applicationAdmin&&!clientId)throw new Error("Choose a client for support access");return applicationAdmin?`/auth/applications/clients/${encodeURIComponent(clientId!)}/members`:clientId?`/auth/clients/${encodeURIComponent(clientId)}/members`:'/auth/applications/members'}
 private supportTarget(support:boolean,targetApplicationId?:string):Record<string,string>{if(support&&(!targetApplicationId||!/^[a-z][a-z0-9-]{0,39}$/.test(targetApplicationId)))throw new Error('Choose the target application for support access');if(!support&&targetApplicationId!==undefined)throw new Error('Target application requires support authorization');return support?{targetApplicationId:targetApplicationId!}:{}}
 async users(clientId?:string,applicationAdmin=false,targetApplicationId?:string):Promise<UserRecord[]>{const target=this.supportTarget(applicationAdmin,targetApplicationId);const path=this.memberPath(clientId,applicationAdmin)+(applicationAdmin?'?'+new URLSearchParams(target):'');const r=record(await this.call(path));if(!Array.isArray(r.users))throw new Error('Invalid user list');return r.users.map(value=>{const u=record(value);if(!Array.isArray(u.roles))throw new Error('Invalid user roles');return {sub:string(u.sub),email:string(u.email),firstName:string(u.firstName),lastName:string(u.lastName),roles:u.roles.map(string)}})}
 async grantUser(input:NewUser,clientId?:string,support?:SupportAuthorization,targetApplicationId?:string,repairMissingAdmission=false):Promise<void>{const target=this.supportTarget(!!support,targetApplicationId);if(repairMissingAdmission&&!support)throw new Error('Admission repair requires support authorization');await this.call(this.memberPath(clientId,!!support),'POST',{...input,...target,...(support?{supportAuthorization:support}:{}),...(repairMissingAdmission?{repairMissingAdmission:true}:{})})}
 async removeUser(sub:string,clientId?:string,support?:SupportAuthorization,targetApplicationId?:string):Promise<void>{const target=this.supportTarget(!!support,targetApplicationId);await this.call(this.memberPath(clientId,!!support)+'/'+encodeURIComponent(sub),'DELETE',support?{...target,supportAuthorization:support}:undefined)}
 async setUserRoles(sub:string,roles:string[],clientId?:string,support?:SupportAuthorization,targetApplicationId?:string):Promise<void>{const target=this.supportTarget(!!support,targetApplicationId);await this.call(this.memberPath(clientId,!!support)+'/'+encodeURIComponent(sub),'PUT',{roles,...target,...(support?{supportAuthorization:support}:{})})}
 async saveUserProfile(sub:string,firstName:string,lastName:string,clientId?:string,applicationAdmin=false,targetApplicationId?:string,support?:SupportAuthorization):Promise<void>{const target=this.supportTarget(applicationAdmin,targetApplicationId);if(applicationAdmin!==!!support)throw new Error('Support profile changes require support authorization');await this.call(this.memberPath(clientId,applicationAdmin)+'/'+encodeURIComponent(sub)+'/profile','PUT',{firstName,lastName,...target,...(support?{supportAuthorization:support}:{})})}
 async selectDestination(applicationId:string,clientId?:string):Promise<void>{await this.call('/auth/select-client','POST',{applicationId,...(clientId?{clientId}:{})});await this.refresh();const identity=this.sessionIdentity();if(identity.applicationId!==applicationId||identity.clientId!==clientId)throw new Error('Selection was not applied. Sign in again.');this.dispatchEvent(new CustomEvent('selection',{detail:{applicationId,clientId}}))}
 async selectClient(clientId:string):Promise<void>{const applicationId=this.sessionIdentity().applicationId;if(!applicationId)throw new Error('Choose an application first');await this.selectDestination(applicationId,clientId)}
}
