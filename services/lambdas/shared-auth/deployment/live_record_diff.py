"""Compare private real-pool snapshots with captured Workspace record templates.

Identities, chosen labels, verified public-key material and clocks are explicit
fixture inputs. Only passkey-key hashing and APP roles are approved shape changes.
OTP values are read only from private input files and are never printed.
"""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,uuid
ROOT=Path(__file__).resolve().parents[1]
DIRECTORY=ROOT/'.deployment'/'acceptance'


def check():
    state=json.loads((DIRECTORY/'client-state.json').read_text());runtime=json.loads((DIRECTORY/'runtime.json').read_text());inputs=json.loads((DIRECTORY/'probe-input.json').read_text())
    fixtures={c['name']:c['item']for c in json.loads((ROOT/'fixtures/workspace/records.json').read_text())['cases']}
    app=runtime['applications'][0];pk='USER#'+state['sub'];checks=[];failures=[]
    def clock(row,field):
        value=row[field];dt=datetime.fromisoformat(value.replace('Z','+00:00'))
        if not value.endswith('Z')or dt>datetime.now(timezone.utc):raise ValueError('Invalid source clock')
        return value
    def code_hash(filename):
        code=(DIRECTORY/filename).read_text().strip()
        if len(code)!=6 or not code.isdigit():raise ValueError('Invalid private code input')
        return hashlib.sha256(code.encode()).hexdigest()
    claims=json.loads(__import__('base64').urlsafe_b64decode(state['tokens']['idToken'].split('.')[1]+'=='))if state.get('tokens')else{}
    phases=[s['phase']for s in state['snapshots']]
    for snapshot in state['snapshots']:
        phase=snapshot['phase'];position=phases.index(phase);registered='register'in phases[:position+1];used='passkey-login'in phases[:position+1];selected='select'in phases[:position+1];changed=phase=='email-new'
        expected_keys={'PROFILE','CLIENT#acceptance-client'}|{'APP#'+a['id']for a in runtime['applications']}
        credential=state.get('credential')
        if registered:expected_keys.add('PASSKEY#'+hashlib.sha256(credential['credentialId'].encode()).hexdigest())
        if selected:expected_keys.add('SELECTION#'+app['clientId']+'#'+claims['custom:authSessionId'])
        if phase in('email-start','email-current'):expected_keys.add('PENDING_EMAIL_CHANGE')
        actual_keys={r['sk']for r in snapshot['rows']}
        if actual_keys!=expected_keys:failures.append({'phase':phase,'reason':'unexpected record keys','missing':sorted(expected_keys-actual_keys),'extra':sorted(actual_keys-expected_keys)})
        for row in snapshot['rows']:
            sk=row['sk'];template=None
            if sk=='PROFILE':
                template={**fixtures['profile-create'],'pk':pk,'firstName':'Temporary','lastName':'Acceptance','email':inputs['newEmail']if changed else inputs['email'],'updatedBy':'system:AuthenticationBootstrap','createdAt':clock(row,'createdAt'),'updatedAt':clock(row,'updatedAt')}
            elif sk.startswith('APP#'):
                template={**fixtures['application-grant'],'pk':pk,'sk':sk,'grantedBy':'system:AuthenticationBootstrap','grantedAt':clock(row,'grantedAt'),'roles':['Basic']if sk=='APP#client-app'else['Admin']}
            elif sk.startswith('CLIENT#'):
                template={**fixtures['client-membership'],'pk':pk,'sk':'CLIENT#acceptance-client','clientId':'acceptance-client','email':inputs['newEmail']if changed else inputs['email'],'vendor':app['vendor'],'roles':['Admin'],'grantedBy':'system:Acceptance','rolesUpdatedBy':'system:Acceptance','grantedAt':clock(row,'grantedAt'),'rolesUpdatedAt':clock(row,'rolesUpdatedAt')}
            elif sk.startswith('PASSKEY#'):
                template={**fixtures['passkey-register'],'pk':pk,'sk':'PASSKEY#'+hashlib.sha256(credential['credentialId'].encode()).hexdigest(),'userId':state['sub'],'cognitoUsername':state['username'],'email':inputs['email'],'credentialId':credential['credentialId'],'publicKey':credential['publicKey'],'counter':1 if used else 0,'transports':['internal'],'deviceType':'singleDevice','backedUp':False,'friendlyName':'Temporary acceptance authenticator','rpId':app['rpId'],'brand':app['rpId'],'createdAt':clock(row,'createdAt'),'updatedAt':clock(row,'updatedAt')}
                if used:template['lastUsedAt']=clock(row,'lastUsedAt')
            elif sk.startswith('SELECTION#'):
                created=clock(row,'createdAt');session=claims['custom:authSessionId']
                if uuid.UUID(row['switchId']).version!=4:raise ValueError('Invalid selection switch id')
                template={**fixtures['selection-client'],'pk':pk,'sk':f'SELECTION#{app["clientId"]}#{session}','userSub':state['sub'],'appClientId':app['clientId'],'sessionId':session,'switchId':row['switchId'],'kind':'client','applicationId':app['id'],'companyId':'acceptance-client','createdAt':created,'ttl':int(datetime.fromisoformat(created.replace('Z','+00:00')).timestamp())+30*86400}
            elif sk=='PENDING_EMAIL_CHANGE':
                uuid.UUID(row['changeId']);created=clock(row,'createdAt');start=int(datetime.fromisoformat(created.replace('Z','+00:00')).timestamp())
                base='email-start'if phase=='email-start'else'email-verify-current'
                ttl=start+900 if phase=='email-start'else row['ttl']
                if not start+900<=ttl<=int(datetime.now(timezone.utc).timestamp())+900:raise ValueError('Pending lifetime differs from source 900-second window')
                template={**fixtures[base],'pk':pk,'changeId':row['changeId'],'currentEmail':inputs['email'],'newEmail':inputs['newEmail'],'currentOtp':code_hash('current-email-code.secret.txt'),'createdAt':created,'ttl':ttl}
                if phase=='email-current':template['newOtp']=code_hash('new-email-code.secret.txt')
            if template is None:failures.append({'phase':phase,'key':sk,'reason':'unsupported record family'});continue
            differing=[k for k in set(template)|set(row)if row.get(k)!=template.get(k)or(k in row)!=(k in template)]
            if differing:failures.append({'phase':phase,'key':sk,'differingAttributes':sorted(differing)})
            checks.append({'phase':phase,'key':sk,'passed':not differing})
    result={'passed':not failures,'sourceFixtureCases':len(fixtures),'liveRecordComparisons':len(checks),'approvedShapeChanges':['PASSKEY sort-key hash','configured APP roles','selected application and fresh switch ID on SELECTION row'],'failureCount':len(failures),'failures':failures,'checks':checks}
    (DIRECTORY/'record-diff.json').write_text(json.dumps(result,indent=2)+'\n');return result
