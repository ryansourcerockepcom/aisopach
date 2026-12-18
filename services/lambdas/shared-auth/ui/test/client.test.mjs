import test from 'node:test';
import assert from 'node:assert/strict';
import {AuthClient} from '../dist/client.js';
globalThis.location=new URL('https://app.example.test');
const token=id=>'header.'+Buffer.from(JSON.stringify(id)).toString('base64url')+'.signature';
const tokens={accessToken:'access',idToken:token({sub:'subject','custom:applicationId':'portal','custom:clientId':'client-a'}),refreshToken:'refresh',expiresIn:900};
test('embedded OTP flow carries the Cognito session and uses current tokens for client selection and refresh',async()=>{
 const requests=[];const replies=[{username:'opaque-uuid',step:{challenge:{kind:'emailCode',session:'session-a',email:'j***@example.test'}}},{tokens},{success:true},{tokens}];
 globalThis.fetch=async(url,options)=>{requests.push({url:String(url),...options});return Response.json(replies.shift())};
 const client=new AuthClient({apiBaseUrl:'/',applicationId:'portal'});let changes=0;client.addEventListener('session',()=>changes++);
 const challenge=await client.signIn('jane@example.test');assert.equal(challenge.kind,'emailCode');await client.answerCode('123456');assert.equal(changes,1);
 assert.deepEqual(JSON.parse(requests[1].body),{username:'opaque-uuid',session:'session-a',answer:{kind:'emailCode',code:'123456'}});
 await client.selectClient('client-a');assert.equal(changes,2);assert.equal(requests[2].headers.authorization,'Bearer access');assert.equal(requests[2].headers['x-auth-application'],'portal');
 assert.deepEqual(JSON.parse(requests[3].body),{refreshToken:'refresh',idToken:tokens.idToken});
});
test('failed profile writes stay visible and email verification resends do not invent a code',async()=>{
 let request;globalThis.fetch=async(_,options)=>{request=options;return Response.json({error:'Code expired'},{status:400})};
 const client=new AuthClient({apiBaseUrl:'/',applicationId:'portal'});
 await assert.rejects(client.verifyEmailChange('resend-new'),/Code expired/);assert.deepEqual(JSON.parse(request.body),{step:'resend-new'});
});
test('selected-client mismatch in refreshed Cognito tokens blocks completion',async()=>{
 const client=new AuthClient({apiBaseUrl:'/',applicationId:'portal'});client.session=tokens;
 let call=0;globalThis.fetch=async()=>Response.json(call++===0?{success:true}:{tokens:{...tokens,idToken:token({sub:'subject','custom:applicationId':'portal','custom:clientId':'other'})}});
 await assert.rejects(client.selectClient('client-a'),/Selection was not applied/);
});

test('near-expiry protected requests share one Cognito refresh and use the new access token',async()=>{
 const requests=[];const client=new AuthClient({apiBaseUrl:'/',applicationId:'portal'});client.session={...tokens,expiresIn:1};
 globalThis.fetch=async(url,options)=>{requests.push({path:new URL(url).pathname,...options});await Promise.resolve();return Response.json(new URL(url).pathname==='/auth/refresh'?{tokens:{...tokens,accessToken:'fresh-access'}}:{firstName:'Jane',lastName:'Doe',email:'jane@example.test'})};
 await Promise.all([client.profile(),client.profile()]);assert.equal(requests.filter(r=>r.path==='/auth/refresh').length,1);assert.ok(requests.filter(r=>r.path==='/auth/profile').every(r=>r.headers.authorization==='Bearer fresh-access'));
});

test('explicit sign-out clears local tokens while reporting a real server failure',async()=>{
 const client=new AuthClient({apiBaseUrl:'/',applicationId:'portal'});client.session=tokens;let visibleError=null;client.addEventListener('sessionerror',e=>visibleError=e.detail.message);
 globalThis.fetch=async()=>Response.json({error:'Failed to sign out'},{status:500});
 await assert.rejects(client.signOut(),/Failed to sign out/);assert.equal(client.session,null);assert.equal(visibleError,'Failed to sign out');
});

test('application and client portal views retain the same login and selection without selecting again',async()=>{
 const scoped={...tokens,idToken:token({sub:'user-a','custom:clientId':'client-a','custom:authSessionId':'login-a'})};
 const client=new AuthClient({apiBaseUrl:'/',applicationId:'single-app'});client.session=scoped;const before=client.sessionIdentity();const requests=[];
 globalThis.fetch=async(url,options)=>{requests.push({path:new URL(url).pathname,...options});return Response.json({users:[]})};
 await client.users();await client.users('client-a');await client.users();
 assert.deepEqual(client.sessionIdentity(),before);assert.equal(client.session,scoped);
 assert.deepEqual(requests.map(r=>r.path),['/auth/applications/members','/auth/clients/client-a/members','/auth/applications/members']);
 assert.ok(requests.every(r=>r.headers.authorization==='Bearer access'&&r.headers['x-auth-application']==='single-app'));
});
test('support actions carry Workspace reasons only to application-admin client routes',async()=>{
 const {supportAuthorization}=await import('../dist/client.js');
 assert.throws(()=>supportAuthorization('CLIENT_ADMIN_REQUEST',''),/name or title/);
 assert.throws(()=>supportAuthorization('OTHER','Operator'),/reason/);
 const support=supportAuthorization('CLIENT_ADMIN_REQUEST',' Jane, Client Administrator ');
 const calls=[];globalThis.fetch=async(url,options)=>{calls.push({url:String(url),...options});return Response.json({success:true})};
 const client=new AuthClient({apiBaseUrl:'/',applicationId:'portal'});client.session=tokens;
 await client.setUserRoles('user-a',['Admin'],'client-a',support,'customer-portal');
 assert.match(calls[0].url,/\/auth\/applications\/clients\/client-a\/members\/user-a$/);
 assert.deepEqual(JSON.parse(calls[0].body),{roles:['Admin'],targetApplicationId:'customer-portal',supportAuthorization:{authorizationReason:'CLIENT_ADMIN_REQUEST',authorizedBy:'Jane, Client Administrator'}});
 await client.removeUser('user-a','client-a');
 assert.match(calls[1].url,/\/auth\/clients\/client-a\/members\/user-a$/);assert.equal(calls[1].body,undefined);
});
test('brand navigation signs out before changing domains and unknown hostnames have no default brand',async()=>{
 const {resolveApplication}=await import('../dist/client.js');
 assert.equal(resolveApplication([{apexDomain:'one.test'},{apexDomain:'two.test'}],'portal.two.test').apexDomain,'two.test');
 assert.throws(()=>resolveApplication([{apexDomain:'one.test'}],'one.testevil.com'),/Unknown/);
 const order=[];const prior=globalThis.location;globalThis.location={origin:'https://portal.one.test',assign:url=>order.push(['navigate',url])};
 globalThis.fetch=async()=>{order.push(['signout']);return Response.json({success:true})};
 const client=new AuthClient({apiBaseUrl:'https://auth-api.one.test',applicationId:'one'});client.session=tokens;
 await client.moveToBrand('https://portal.two.test');assert.equal(client.session,null);assert.deepEqual(order,[['signout'],['navigate','https://portal.two.test/']]);globalThis.location=prior;
});
test('application and company switching refreshes the same login and checks the chosen token context',async()=>{
 const old={...tokens,idToken:token({sub:'subject','custom:applicationId':'admin','custom:clientId':'one'})};
 const next={...tokens,accessToken:'new-access',idToken:token({sub:'subject','custom:applicationId':'client','custom:clientId':'two'})};
 const requests=[];globalThis.fetch=async(url,options)=>{requests.push({url:String(url),...options});return Response.json(requests.length===1?{success:true}:{tokens:next})};
 const client=new AuthClient({apiBaseUrl:'https://auth-api.example.test',applicationId:'portal'});client.session=old;
 await client.selectDestination('client','two');assert.deepEqual(JSON.parse(requests[0].body),{applicationId:'client',clientId:'two'});assert.deepEqual(JSON.parse(requests[1].body),{refreshToken:old.refreshToken,idToken:old.idToken});assert.equal(client.session.accessToken,'new-access');assert.deepEqual(client.sessionIdentity(),{sub:'subject',applicationId:'client',clientId:'two'});assert.ok(!requests.some(request=>request.url.endsWith('/auth/start')));
});

test('CMP delegated membership requests keep the actor header and require an explicit independent target for every support action',async()=>{
 const client=new AuthClient({apiBaseUrl:'/',applicationId:'admin-portal'});client.session=tokens;
 const support={authorizationReason:'INITIAL_ACCOUNT_SETUP'};const requests=[];
 globalThis.fetch=async(url,options)=>{requests.push({url:new URL(url),...options});return Response.json(options.method==='GET'?{users:[]}:{success:true})};
 await assert.rejects(client.users('practice',true));await assert.rejects(client.grantUser({firstName:'New',lastName:'User',email:'new@example.test',roles:['Basic']},'practice',support));assert.equal(requests.length,0);
 await client.users('practice',true,'customer-portal');
 await client.grantUser({firstName:'New',lastName:'User',email:'new@example.test',roles:['Basic']},'practice',support,'customer-portal',true);
 await client.setUserRoles('user',['Basic'],'practice',support,'customer-portal');
 await client.saveUserProfile('user','New','Name','practice',true,'customer-portal',support);
 await client.removeUser('user','practice',support,'customer-portal');
 assert.ok(requests.every(r=>r.headers['x-auth-application']==='admin-portal'&&r.headers.authorization==='Bearer access'));
 assert.equal(requests[0].url.searchParams.get('targetApplicationId'),'customer-portal');
 for(const r of requests.slice(1)){const b=JSON.parse(r.body);assert.equal(b.targetApplicationId,'customer-portal');assert.deepEqual(b.supportAuthorization,support)}
 assert.equal(JSON.parse(requests[1].body).repairMissingAdmission,true);
});
