"""Disposable, IAM-invoked real-pool acceptance stack. No application DNS/CDN edits.

The edge request envelope and RP origin are explicit test fixtures. Cognito,
DynamoDB, AVP, delivery, deployed Rust handlers and their records are real.
"""
from pathlib import Path
import base64,json,secrets,urllib.request,uuid
from .aws import Aws,absent,owned
from .config import require,tags,table_plans,directory_mapping
from .foundation import Foundation,pool_update
from .permissions import reconcile
from .artifacts import ROOT,PRIVATE,verify_build,package
from .release import clients,role,allow,lambda_function,permission,runtime_config

DIRECTORY=PRIVATE/'acceptance'
PROFILE='darice';ACCOUNT='486553676298';REGION='us-east-2';PREFIX='shared-tools-temp'


def load():
    c=json.loads((DIRECTORY/'config.json').read_text())
    if 'clientTable' in c['resources']:
        require('clientDirectory' not in c['resources'],'Conflicting directory configuration')
        c['resources']['clientDirectory']={'tableName':c['resources'].pop('clientTable')}
    c['resources']['clientDirectory']=directory_mapping(c['resources']['clientDirectory'])
    require(c['aws']=={'profile':PROFILE,'accountId':ACCOUNT,'region':REGION},'Acceptance target differs from the approved Darice account')
    require(c['resources']['userPool']==PREFIX and c['project']==PREFIX,'Acceptance pool/project differs')
    require(all((v['tableName']if k=='clientDirectory'else v).startswith(PREFIX)for k,v in c['resources'].items()if k!='auditMetricNamespace'),'Temporary resource escaped its prefix')
    return c


def prepare():
    DIRECTORY.mkdir(parents=True,exist_ok=True,mode=0o700)
    path=DIRECTORY/'config.json'
    if path.exists():return load()
    c=json.loads((ROOT/'project.example.json').read_text());c.update(exampleOnly=False,project=PREFIX,ownerId=str(uuid.uuid4()))
    c['aws']={'profile':PROFILE,'accountId':ACCOUNT,'region':REGION}
    c['resources']={k:({**v,'tableName':PREFIX+v['tableName'].removeprefix('example-dev')}if k=='clientDirectory'else PREFIX+v.removeprefix('example-dev'))for k,v in c['resources'].items()}
    c['resources']['userPool']=PREFIX
    c['branding']={'name':'Shared Tools temporary acceptance'}
    # These are fixture inputs to IAM Lambda Invoke, not claimed AWS edge resources.
    c['hosting']={'apiHostname':PREFIX+'.invalid'}
    app=c['applications'][0];app.update(clientName=PREFIX+'-web',vendor=PREFIX,rpId=PREFIX+'.invalid',origins=['https://'+PREFIX+'.invalid'],callbackUrls=['https://'+PREFIX+'.invalid/callback'])
    c['email']={'provider':'mailgun','senderIdentity':'verification@auxilar.com','apiKeySecretName':'auxilar-mailgun-api','apiRegion':'us'}
    path.write_text(json.dumps(c,indent=2)+'\n');path.chmod(0o600)
    return load()


def component_plan(c):
    tables=table_plans(c)
    directory=c['resources']['clientDirectory'];keys=[(directory['partitionKeyAttribute'],'HASH')]
    if directory['sortKeyAttribute']:keys.append((directory['sortKeyAttribute'],'RANGE'))
    for logical,name,keys,ttl in [('directory',directory['tableName'],keys,'ttl'),('audit',c['resources']['auditTable'],[('pk','HASH'),('sk','RANGE')],'expiresAt')]:
        tables[logical]={'create':{'TableName':name,'KeySchema':[{'AttributeName':k,'KeyType':v}for k,v in keys],
            'AttributeDefinitions':[{'AttributeName':k,'AttributeType':'S'}for k,_ in keys],'BillingMode':'PAY_PER_REQUEST','DeletionProtectionEnabled':True,
            'Tags':[{'Key':k,'Value':v}for k,v in tags(c).items()]},'arn':f'arn:aws:dynamodb:{REGION}:{ACCOUNT}:table/{name}',
            'pointInTimeRecovery':{'PointInTimeRecoveryEnabled':True,'RecoveryPeriodInDays':35},'ttlAttribute':ttl}
    pool={'PoolName':PREFIX,'DeletionProtection':'ACTIVE','UserPoolTier':'ESSENTIALS','AdminCreateUserConfig':{'AllowAdminCreateUserOnly':True},
          'UsernameConfiguration':{'CaseSensitive':True},'AliasAttributes':['email'],'Schema':[{'Name':'email','AttributeDataType':'String','Mutable':True,'Required':False}],'MfaConfiguration':'OFF','UserPoolTags':tags(c)}
    return {'tables':tables,'cognito':{'pool':pool}}


def save(receipt):
    p=DIRECTORY/'resources.json';p.write_text(json.dumps(receipt,indent=2)+'\n');p.chmod(0o600)


def foundation():
    c=prepare();aws=Aws(c);aws.guard();f=Foundation(c,aws,plan=component_plan(c));tables=f.tables();pool=f.pool();ids=clients(aws,c,pool['poolId']);stores=reconcile(c,aws)
    receipt={'accountId':ACCOUNT,'region':REGION,'pool':pool,'clients':ids,'stores':stores,'tables':tables,'ownerId':c['ownerId'],'liveAcceptancePassed':False}
    save(receipt)
    return {'poolId':pool['poolId'],'poolName':PREFIX,'tables':{k:v['tableName']for k,v in tables.items()},'accountId':ACCOUNT,'region':REGION}


def apply():
    c=load();aws=Aws(c);aws.guard();built=verify_build();r=json.loads((DIRECTORY/'resources.json').read_text());f=Foundation(c,aws,plan=component_plan(c))
    require(r['ownerId']==c['ownerId'],'Acceptance receipt owner differs')
    sending=aws.call('secretsmanager','describe-secret',{'SecretId':c['email']['apiKeySecretName']})
    require(not sending.get('DeletedDate'),'Reference sending secret is unavailable')
    # Verify the public sender address, without loading the sending API key here.
    source=aws.call('lambda','get-function-configuration',{'FunctionName':'auxilar-auth-SendOtp'})['Environment']['Variables']
    require(source['MAILGUN_API_KEY_SECRET_ARN']==sending['ARN'] and source['MAILGUN_DOMAIN']=='auxilar.com','Reference sender configuration changed')
    value=aws.call('secretsmanager','get-secret-value',{'SecretId':source['MAILGUN_FROM_SECRET_ARN']})['SecretString']
    if value.startswith('{'):
        entries=list(json.loads(value).values());require(len(entries)==1 and isinstance(entries[0],str),'Ambiguous sender identity');value=entries[0]
    require(value==c['email']['senderIdentity'],'Reference sender identity changed')
    origin=f.secret(c['resources']['originSecretName'])
    if not origin['configured']:aws.call('secretsmanager','put-secret-value',{'SecretId':origin['arn'],'SecretString':secrets.token_urlsafe(32)})
    runtime=runtime_config(c,r['pool']['poolId'],r['clients'],r['stores'],'fixtureedge',origin['arn'],sending['ARN'])
    (DIRECTORY/'runtime.json').write_text(json.dumps(runtime,indent=2)+'\n')
    issuer=f'https://cognito-idp.{REGION}.amazonaws.com/{r["pool"]["poolId"]}'
    with urllib.request.urlopen(issuer+'/.well-known/jwks.json',timeout=10)as response:jwks=json.load(response)
    require(jwks.get('keys'),'Pool JWKS is empty')
    (DIRECTORY/'jwks.json').write_text(json.dumps(jwks)+'\n')
    auth=r['tables']['auth']['tableArn'];exchange=r['tables']['exchangeCodes']['tableArn'];audit=r['tables']['audit']['tableArn'];directory=r['tables']['directory']['tableArn'];functions={};hashes={}
    for binary,field in [('auth-api','apiFunction'),('auth-triggers','triggerFunction'),('origin-authorizer','originFunction')]:
        name=c['resources'][field];log='/aws/lambda/'+name
        groups=aws.call('logs','describe-log-groups',{'logGroupNamePrefix':log}).get('logGroups',[]);matching=[g for g in groups if g['logGroupName']==log]
        if matching:
            arn=matching[0].get('logGroupArn')or matching[0]['arn'].removesuffix(':*');owned(aws.call('logs','list-tags-for-resource',{'resourceArn':arn}).get('tags'),tags(c),log)
        else:aws.call('logs','create-log-group',{'logGroupName':log,'tags':tags(c)})
        aws.call('logs','put-retention-policy',{'logGroupName':log,'retentionInDays':7})
        statements=[allow(['logs:CreateLogStream','logs:PutLogEvents'],[f'arn:aws:logs:{REGION}:{ACCOUNT}:log-group:{log}:*']),allow(['secretsmanager:GetSecretValue'],[origin['arn']])]
        if binary!='origin-authorizer':statements +=[allow(['dynamodb:GetItem','dynamodb:Query','dynamodb:Scan','dynamodb:PutItem','dynamodb:UpdateItem','dynamodb:DeleteItem','dynamodb:ConditionCheckItem'],[auth,auth+'/index/*']),allow(['dynamodb:PutItem'],[audit]),allow(['secretsmanager:GetSecretValue'],[sending['ARN']])]
        if binary=='auth-api':statements +=[allow(['dynamodb:PutItem','dynamodb:DeleteItem'],[exchange]),allow(['dynamodb:GetItem'],[directory]),allow(['cognito-idp:ListUsers','cognito-idp:AdminCreateUser','cognito-idp:AdminGetUser','cognito-idp:AdminUpdateUserAttributes','cognito-idp:AdminSetUserPassword','cognito-idp:AdminUserGlobalSignOut'],[r['pool']['poolArn']]),allow(['verifiedpermissions:IsAuthorized'],[s['policyStoreArn']for s in r['stores'].values()])]
        execution=role(aws,c,PREFIX+'-'+binary,statements);path,digest=package(binary,runtime,jwks);functions[binary]=lambda_function(aws,c,name,execution,path,digest);hashes[binary]=digest
    arn=functions['auth-triggers'];permission(aws,c['resources']['triggerFunction'],'AuthenticationCognito','cognito-idp.amazonaws.com',r['pool']['poolArn'],ACCOUNT)
    desired={k:arn for k in ['DefineAuthChallenge','CreateAuthChallenge','VerifyAuthChallengeResponse','PostAuthentication']};desired['PreTokenGenerationConfig']={'LambdaArn':arn,'LambdaVersion':'V2_0'}
    current=aws.call('cognito-idp','describe-user-pool',{'UserPoolId':r['pool']['poolId']})['UserPool'];owned(current.get('UserPoolTags'),tags(c),PREFIX)
    existing=current.get('LambdaConfig',{})
    require(all(existing.get(k)in(None,v)for k,v in desired.items()),'Unrelated pool trigger binding')
    if any(existing.get(k)!=v for k,v in desired.items()):aws.call('cognito-idp','update-user-pool',pool_update(current,r['pool']['poolId'],LambdaConfig={**existing,**desired}))
    actual=aws.call('cognito-idp','describe-user-pool',{'UserPoolId':r['pool']['poolId']})['UserPool']
    require(all(actual['LambdaConfig'].get(k)==v for k,v in desired.items()),'Trigger readback differs')
    r.update(functions=functions,artifactSha256=hashes,runtimeConfig=runtime,sourceSha256=built['sourceSha256']);save(r)
    return {'poolId':r['pool']['poolId'],'functions':functions,'sourceSha256':built['sourceSha256'],'publicIngressDeployed':False}


def readback():
    c=load();a=Aws(c);a.guard();r=json.loads((DIRECTORY/'resources.json').read_text());f=Foundation(c,a,plan=component_plan(c))
    require(r['ownerId']==c['ownerId'],'Acceptance receipt owner differs')
    # Reconcile/read back the exact component plan; unchanged resources converge.
    tables=f.tables();pool=f.pool();ids=clients(a,c,pool['poolId']);stores=reconcile(c,a)
    require(tables==r['tables']and pool==r['pool']and ids==r['clients']and stores==r['stores'],'Foundation readback differs')
    for binary,arn in r['functions'].items():
        result=a.call('lambda','get-function',{'FunctionName':arn});owned(result.get('Tags'),tags(c),arn);config=result['Configuration']
        require(config['Runtime']=='provided.al2023'and config['Architectures']==['arm64']and config['CodeSha256']==r['artifactSha256'][binary],'Native artifact readback differs')
    return {'passed':True,'poolId':pool['poolId'],'nativeArtifacts':len(r['functions']),'tables':len(tables),'accountId':ACCOUNT,'region':REGION,'authStreamArn':tables['auth']['streamArn'],'auditProcessor':tables['auth']['auditProcessor']}


def cleanup(*,abandon=False):
    c=load();a=Aws(c);a.guard();r=json.loads((DIRECTORY/'resources.json').read_text())
    if not abandon:
        evidence=json.loads((DIRECTORY/'live-acceptance.json').read_text())
        require(evidence.get('passed')is True and all(v=='passed'for v in evidence['flows'].values()),'Cleanup requires successful recorded acceptance')
        require(evidence['poolId']==r['pool']['poolId']and evidence['accountId']==ACCOUNT,'Cleanup evidence target differs')
    require(r['accountId']==ACCOUNT and r['region']==REGION and r['ownerId']==c['ownerId'],'Cleanup target/owner differs')
    # Complete ownership preflight before any deletion; no wildcard resource sweep.
    targets=[]
    for binary,arn in r['functions'].items():
        require(arn==f'arn:aws:lambda:{REGION}:{ACCOUNT}:function:'+c['resources'][{'auth-api':'apiFunction','auth-triggers':'triggerFunction','origin-authorizer':'originFunction'}[binary]],'Function target differs')
        actual=absent(a,'lambda','get-function',{'FunctionName':arn},{'ResourceNotFoundException'})
        if actual:owned(actual.get('Tags'),tags(c),arn);targets.append(('function',arn))
        name=r['roles'][binary];require(name==c['resources']['rolePrefix']+'-'+binary,'Role target differs');role_data=absent(a,'iam','get-role',{'RoleName':name},{'NoSuchEntity'})
        if role_data:
            owned(role_data['Role'].get('Tags'),tags(c),name)
            require(not a.call('iam','list-attached-role-policies',{'RoleName':name}).get('AttachedPolicies'),'Unexpected managed role policy')
            require(set(a.call('iam','list-role-policies',{'RoleName':name}).get('PolicyNames',[])).issubset({'Authentication'}),'Unexpected inline role policy')
            targets.append(('role',name))
    mapping={'auth':'authTable','exchangeCodes':'exchangeCodeTable','directory':'clientDirectory','audit':'auditTable'}
    for logical,t in r['tables'].items():
        name=t['tableName'];require(name==(c['resources']['clientDirectory']['tableName']if logical=='directory'else c['resources'][mapping[logical]]),'Table target differs')
        actual=absent(a,'dynamodb','describe-table',{'TableName':name},{'ResourceNotFoundException'})
        if actual:
            require(actual['Table']['TableArn']==t['tableArn'],'Table ARN differs');owned(a.call('dynamodb','list-tags-of-resource',{'ResourceArn':t['tableArn']}).get('Tags'),tags(c),name);targets.append(('table',name))
    pool=absent(a,'cognito-idp','describe-user-pool',{'UserPoolId':r['pool']['poolId']},{'ResourceNotFoundException'})if r['pool'].get('poolId')else None
    if pool:
        require(pool['UserPool']['Name']==PREFIX,'Pool name differs');owned(pool['UserPool'].get('UserPoolTags'),tags(c),PREFIX)
    for store in {s['policyStoreId']:s for s in r['stores'].values()}.values():
        actual=absent(a,'verifiedpermissions','get-policy-store',{'policyStoreId':store['policyStoreId']},{'ResourceNotFoundException'})
        if actual:
            require(actual['arn']==store['policyStoreArn'],'Store ARN differs');owned(a.call('verifiedpermissions','list-tags-for-resource',{'resourceArn':actual['arn']}).get('tags'),tags(c),'Acceptance policy store');targets.append(('store',store['policyStoreId']))
    secret=r['runtimeConfig']['origin']['originSecretArn'];s=absent(a,'secretsmanager','describe-secret',{'SecretId':secret},{'ResourceNotFoundException'})
    if s:require(s['Name']==c['resources']['originSecretName'],'Origin secret name differs');owned(s.get('Tags'),tags(c),'Origin secret');targets.append(('secret',secret))
    for field in('apiFunction','triggerFunction','originFunction'):
        name='/aws/lambda/'+c['resources'][field];groups=a.call('logs','describe-log-groups',{'logGroupNamePrefix':name}).get('logGroups',[])
        exact=[g for g in groups if g['logGroupName']==name]
        if exact:
            arn=exact[0].get('logGroupArn')or exact[0]['arn'].removesuffix(':*');owned(a.call('logs','list-tags-for-resource',{'resourceArn':arn}).get('tags'),tags(c),name);targets.append(('log',name))
    if pool:
        a.call('cognito-idp','update-user-pool',pool_update(pool['UserPool'],r['pool']['poolId'],DeletionProtection='INACTIVE'))
        a.call('cognito-idp','delete-user-pool',{'UserPoolId':r['pool']['poolId']})
    deleted=[]
    for kind,target in targets:
        if kind=='function':a.call('lambda','delete-function',{'FunctionName':target})
        elif kind=='role':
            policies=a.call('iam','list-role-policies',{'RoleName':target}).get('PolicyNames',[])
            if 'Authentication'in policies:a.call('iam','delete-role-policy',{'RoleName':target,'PolicyName':'Authentication'})
            a.call('iam','delete-role',{'RoleName':target})
        elif kind=='table':
            a.call('dynamodb','update-table',{'TableName':target,'DeletionProtectionEnabled':False});a.call('dynamodb','wait',{'TableName':target},waiter='table-exists')
            a.call('dynamodb','delete-table',{'TableName':target});a.call('dynamodb','wait',{'TableName':target},waiter='table-not-exists')
        elif kind=='store':
            from .permissions import pages
            for p in pages(a,'list-policies',{'policyStoreId':target},'policies'):a.call('verifiedpermissions','delete-policy',{'policyStoreId':target,'policyId':p['policyId']})
            a.call('verifiedpermissions','update-policy-store',{'policyStoreId':target,'validationSettings':{'mode':'STRICT'},'deletionProtection':'DISABLED'})
            a.call('verifiedpermissions','delete-policy-store',{'policyStoreId':target})
        elif kind=='secret':a.call('secretsmanager','delete-secret',{'SecretId':target,'ForceDeleteWithoutRecovery':True})
        elif kind=='log':a.call('logs','delete-log-group',{'logGroupName':target})
        deleted.append({'kind':kind,'resource':target})
    require(not r['pool'].get('poolId') or absent(a,'cognito-idp','describe-user-pool',{'UserPoolId':r['pool']['poolId']},{'ResourceNotFoundException'})is None,'Pool deletion was not verified')
    from .release import until
    for kind,target in targets:
        if kind=='function':require(absent(a,'lambda','get-function',{'FunctionName':target},{'ResourceNotFoundException'})is None,'Function still exists')
        elif kind=='role':require(absent(a,'iam','get-role',{'RoleName':target},{'NoSuchEntity'})is None,'Role still exists')
        elif kind=='store':require(absent(a,'verifiedpermissions','get-policy-store',{'policyStoreId':target},{'ResourceNotFoundException'})is None,'Policy store still exists')
        elif kind=='secret':until(lambda:absent(a,'secretsmanager','describe-secret',{'SecretId':target},{'ResourceNotFoundException'}),lambda x:x is None,'Temporary origin-secret deletion')
        elif kind=='log':require(not any(g['logGroupName']==target for g in a.call('logs','describe-log-groups',{'logGroupNamePrefix':target}).get('logGroups',[])),'Log group still exists')
    result={'poolDeleted':True,'poolId':r['pool']['poolId'],'deleted':deleted,'abandoned':abandon,'reusedMailgunSecretDeleted':False,'recovery':'Disposable Cognito users and test records are intentionally removed; no restoration is claimed.'}
    (DIRECTORY/'cleanup.json').write_text(json.dumps(result,indent=2)+'\n');return result


def portal_roles():
    # Supplemental role-engine proof after the pool fixture has been removed.
    # Selection persistence and the Rust permission projection are exercised by
    # the focused portal regression tests; this checks the actual AVP decisions.
    import copy
    from .permissions import pages
    c=copy.deepcopy(load());a=Aws(c);a.guard();path=DIRECTORY/'portal-role-scope.json'
    if path.exists():scope=json.loads(path.read_text())
    else:
        scope={'ownerId':str(uuid.uuid4()),'project':PREFIX+'-portal-check'};path.write_text(json.dumps(scope)+'\n')
    c.update(ownerId=scope['ownerId'],project=scope['project']);stores=reconcile(c,a);store=stores['portal'];sub='portal-switch-fixture';app=c['applications'][0]
    def evaluate(action,client,roles):
        uid={'entityType':'Authentication::User','entityId':sub};rid={'entityType':'Authentication::Resource','entityId':'portal-view'}
        value=lambda s:{'string':s}
        entities={'entityList':[{'identifier':uid,'attributes':{'enabled':{'boolean':True},'userId':value(sub),'appId':value(app['id']),'clientId':value(client),'roles':{'set':[value(r)for r in roles]}},'parents':[]},
            {'identifier':rid,'attributes':{'appId':value(app['id']),'clientId':value(client),'subjectId':value(sub)},'parents':[]}]}
        r=a.call('verifiedpermissions','is-authorized',{'policyStoreId':store['policyStoreId'],'principal':uid,'resource':rid,'action':{'actionType':'Authentication::Action','actionId':action},'entities':entities})
        require(not r.get('errors'),'AVP evaluation returned errors');return r['decision']
    decisions={'applicationAdmin':evaluate('ReadAppUsers','',['Admin']),'clientBasic':evaluate('ReadClientUsers','acceptance-client',['Basic']),'clientAdmin':evaluate('ReadClientUsers','acceptance-client',['Admin'])}
    require(decisions=={'applicationAdmin':'ALLOW','clientBasic':'DENY','clientAdmin':'ALLOW'},'Portal role independence failed')
    owned(a.call('verifiedpermissions','list-tags-for-resource',{'resourceArn':store['policyStoreArn']}).get('tags'),tags(c),'Portal check store')
    for policy in pages(a,'list-policies',{'policyStoreId':store['policyStoreId']},'policies'):a.call('verifiedpermissions','delete-policy',{'policyStoreId':store['policyStoreId'],'policyId':policy['policyId']})
    a.call('verifiedpermissions','update-policy-store',{'policyStoreId':store['policyStoreId'],'validationSettings':{'mode':'STRICT'},'deletionProtection':'DISABLED'})
    a.call('verifiedpermissions','delete-policy-store',{'policyStoreId':store['policyStoreId']})
    require(absent(a,'verifiedpermissions','get-policy-store',{'policyStoreId':store['policyStoreId']},{'ResourceNotFoundException'})is None,'Supplemental policy store still exists')
    result={'passed':True,'decisions':decisions,'temporaryStoreRemoved':True,'selectionPersistence':'Rust and TypeScript regression checks; same login/client selection is retained'}
    (DIRECTORY/'portal-role-check.json').write_text(json.dumps(result,indent=2)+'\n');return result
