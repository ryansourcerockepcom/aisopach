"""Versioned, ownership-checked plan/build/apply/verify; never invoked implicitly.

Lambda and permission reconciliation follow Accounting deployment/auth.py. Runtime
packaging follows deployment/artifacts.py. Organization tables remain consumer-owned.
"""
from copy import deepcopy
import base64
import hashlib
import json
import secrets
import time
import urllib.request
from urllib.parse import urlsplit
from .config import build_plan,client_plan,client_matches,require,tags
from .aws import absent,owned
from .foundation import Foundation,pool_update
from .permissions import reconcile
from .artifacts import PRIVATE,ROOT,verify_build,package


def until(read,predicate,label,attempts=40):
    for attempt in range(attempts):
        result=read()
        if predicate(result):return result
        if attempt+1<attempts:time.sleep(3)
    raise ValueError(f'{label} did not converge; no successful deployment is claimed')


def policy(statements):return {'Version':'2012-10-17','Statement':statements}
def allow(actions,resources):return {'Effect':'Allow','Action':actions,'Resource':resources}


def lambda_function(aws,config,name,role,path,digest):
    expected_tags=tags(config)
    desired={'Runtime':'provided.al2023','Role':role,'Handler':'bootstrap','Timeout':30,'MemorySize':512,
             'Architectures':['arm64'],'Environment':{'Variables':{'AUTH_CONFIG_FILE':'/var/task/config/auth.json'}}}
    old=absent(aws,'lambda','get-function',{'FunctionName':name},{'ResourceNotFoundException'})
    if old is None:
        for attempt in range(6):
            try:
                aws.call('lambda','create-function',{'FunctionName':name,**desired,'Tags':expected_tags,
                    'Code':{'ZipFile':base64.b64encode(path.read_bytes()).decode()}})
                break
            except Exception as error:
                # Retry only IAM propagation, not unrelated provider errors.
                if not getattr(error,'role_propagation',False) or attempt==5:raise
                time.sleep(5)
    else:
        owned(old.get('Tags'),expected_tags,name)
        previous=old['Configuration']
        require(previous['FunctionArn']==f'arn:aws:lambda:{config["aws"]["region"]}:{config["aws"]["accountId"]}:function:{name}', 'Function ARN differs')
        fields={k:v for k,v in desired.items()if k!='Architectures'}
        if any(previous.get(k)!=v for k,v in fields.items()):
            aws.call('lambda','update-function-configuration',{'FunctionName':name,**fields,'RevisionId':previous['RevisionId']})
            until(lambda:aws.call('lambda','get-function',{'FunctionName':name}),lambda r:r['Configuration'].get('LastUpdateStatus')=='Successful','Lambda configuration')
        if previous.get('CodeSha256')!=digest or previous.get('Architectures')!=['arm64']:
            current=aws.call('lambda','get-function',{'FunctionName':name})['Configuration']
            aws.call('lambda','update-function-code',{'FunctionName':name,'ZipFile':base64.b64encode(path.read_bytes()).decode(),'Architectures':['arm64'],'RevisionId':current['RevisionId']})
    final=until(lambda:aws.call('lambda','get-function',{'FunctionName':name}),lambda r:r['Configuration'].get('State')=='Active' and r['Configuration'].get('LastUpdateStatus')=='Successful','Lambda readiness')
    owned(final.get('Tags'),expected_tags,name)
    require(final['Configuration'].get('CodeSha256')==digest and all(final['Configuration'].get(k)==v for k,v in desired.items()),'Lambda artifact/configuration readback differs')
    return final['Configuration']['FunctionArn']


def permission(aws,name,sid,principal,source,account):
    old=absent(aws,'lambda','get-policy',{'FunctionName':name},{'ResourceNotFoundException'})
    rows=[] if old is None else [s for s in json.loads(old['Policy'])['Statement']if s['Sid']==sid]
    require(len(rows)<=1,'Duplicate Lambda permission')
    if rows:
        s=rows[0]
        require(s['Effect']=='Allow' and s['Principal']=={'Service':principal} and s['Action']=='lambda:InvokeFunction'
            and s['Condition'].get('ArnLike',{}).get('AWS:SourceArn')==source
            and s['Condition'].get('StringEquals',{}).get('AWS:SourceAccount')==account,'Existing invoke permission differs')
    else:
        aws.call('lambda','add-permission',{'FunctionName':name,'StatementId':sid,'Action':'lambda:InvokeFunction','Principal':principal,'SourceArn':source,'SourceAccount':account})


def role(aws,config,name,statements):
    trust=policy([{'Effect':'Allow','Principal':{'Service':'lambda.amazonaws.com'},'Action':'sts:AssumeRole'}])
    old=absent(aws,'iam','get-role',{'RoleName':name},{'NoSuchEntity'})
    if old is None:
        aws.call('iam','create-role',{'RoleName':name,'AssumeRolePolicyDocument':json.dumps(trust),'Tags':[{'Key':k,'Value':v}for k,v in tags(config).items()]})
        old=aws.call('iam','get-role',{'RoleName':name})
    owned(old['Role'].get('Tags'),tags(config),name)
    require(old['Role']['AssumeRolePolicyDocument']==trust,'Existing role trust differs')
    actual=absent(aws,'iam','get-role-policy',{'RoleName':name,'PolicyName':'Authentication'},{'NoSuchEntity'})
    desired=policy(statements)
    if actual is None or actual['PolicyDocument']!=desired:
        aws.call('iam','put-role-policy',{'RoleName':name,'PolicyName':'Authentication','PolicyDocument':json.dumps(desired)})
    require(aws.call('iam','get-role-policy',{'RoleName':name,'PolicyName':'Authentication'})['PolicyDocument']==desired,'IAM policy readback differs')
    return old['Role']['Arn']


def clients(aws,config,pool):
    result={};by_name={};listed=[];token=None
    while True:
        response=aws.call('cognito-idp','list-user-pool-clients',{'UserPoolId':pool,'MaxResults':60,**({'NextToken':token}if token else{})})
        listed+=response.get('UserPoolClients',[]);token=response.get('NextToken')
        if not token:break
    for app in config['applications']:
        desired=client_plan(config,app)
        if desired['ClientName'] in by_name:
            result[app['id']]=by_name[desired['ClientName']];continue
        matches=[c for c in listed if c['ClientName']==desired['ClientName']]
        require(len(matches)<=1,'Ambiguous Cognito client name')
        if not matches:
            r=aws.call('cognito-idp','create-user-pool-client',{'UserPoolId':pool,**desired})['UserPoolClient']
        else:
            r=aws.call('cognito-idp','describe-user-pool-client',{'UserPoolId':pool,'ClientId':matches[0]['ClientId']})['UserPoolClient']
            require(not r.get('ClientSecret'),'A secret-bearing client cannot be adopted')
            fields={k:v for k,v in desired.items()if k!='GenerateSecret'}
            if not client_matches(r,fields):
                aws.call('cognito-idp','update-user-pool-client',{'UserPoolId':pool,'ClientId':r['ClientId'],**fields})
        r=aws.call('cognito-idp','describe-user-pool-client',{'UserPoolId':pool,'ClientId':r['ClientId']})['UserPoolClient']
        require(client_matches(r,desired),'Cognito client readback differs')
        require(not r.get('ClientSecret'),'Public client unexpectedly has a secret')
        result[app['id']]=r['ClientId'];by_name[desired['ClientName']]=r['ClientId']
    return result


def api(aws,config):
    matches=[];token=None
    while True:
        r=aws.call('apigatewayv2','get-apis',{'MaxResults':'500',**({'NextToken':token}if token else{})});matches +=[a for a in r.get('Items',[])if a.get('Name')==config['resources']['api']];token=r.get('NextToken')
        if not token:break
    require(len(matches)<=1,'Ambiguous API name')
    if not matches:
        current=aws.call('apigatewayv2','create-api',{'Name':config['resources']['api'],'ProtocolType':'HTTP','DisableExecuteApiEndpoint':True,'Tags':tags(config)})
    else:current=aws.call('apigatewayv2','get-api',{'ApiId':matches[0]['ApiId']})
    owned(current.get('Tags'),tags(config),'Authentication API')
    require(current['ProtocolType']=='HTTP','Existing API protocol differs')
    if not current.get('DisableExecuteApiEndpoint'):aws.call('apigatewayv2','update-api',{'ApiId':current['ApiId'],'DisableExecuteApiEndpoint':True})
    stages=aws.call('apigatewayv2','get-stages',{'ApiId':current['ApiId']}).get('Items',[])
    if not any(s['StageName']=='$default'for s in stages):aws.call('apigatewayv2','create-stage',{'ApiId':current['ApiId'],'StageName':'$default','AutoDeploy':True,'Tags':tags(config)})
    else:
        stage=next(s for s in stages if s['StageName']=='$default')
        if not stage.get('AutoDeploy'):aws.call('apigatewayv2','update-stage',{'ApiId':current['ApiId'],'StageName':'$default','AutoDeploy':True})
    return current['ApiId']


def runtime_config(config,pool,client_ids,stores,api_id,origin_secret,sending_secret=None):
    result={'region':config['aws']['region'],'poolId':pool,'userTable':config['resources']['authTable'],
        'exchangeTable':config['resources']['exchangeCodeTable'],'clientDirectory':deepcopy(config['resources']['clientDirectory']),'auditTable':config['resources']['auditTable'],'auditMetricNamespace':config['resources']['auditMetricNamespace'],
        'jwksPath':'/var/task/config/jwks.json','origin':{'region':config['aws']['region'],'accountId':config['aws']['accountId'],
            'apiId':api_id,'originDomain':config['hosting']['apiHostname'],'originSecretArn':origin_secret},
        'email':deepcopy(config['email']),'applications':[]}
    if result['email']['provider']=='mailgun':
        result['email'].pop('apiKeySecretName');result['email']['apiKeySecretArn']=sending_secret
    for app in config['applications']:
        result['applications'].append({'id':app['id'],'name':app['name'],'clientId':client_ids[app['id']],'vendor':app['vendor'],'rpName':app['loginBranding']['displayName'],'senderIdentity':app['senderIdentity'],'loginBranding':app['loginBranding'],
            'rpId':app['rpId'],'origins':app['origins'],'callbackUrls':app['callbackUrls'],'policyStoreId':stores[app['id']]['policyStoreId'],
            'appRoles':app['roles'],'clientRoles':app['clientRoles'],'clientManagerRoles':[role for role,actions in app['clientRolePermissions'].items()if 'ManageClientUsers'in actions],'managedClientApplications':app.get('managedClientApplications',[]),'clientDirectoryConditions':app.get('clientDirectoryConditions',[])})
    return result


def apply(config,aws,approved_development_pool=None,candidate_approval=None):
    require(not config['exampleOnly'],'Example configuration cannot deploy')
    status=json.loads((ROOT/'release-status.json').read_text())
    require(status.get('deploymentReady') is True or candidate_approval is not None or (approved_development_pool==config['resources']['userPool'] and config['environment']=='dev'),
            'Before release, apply requires an exact approved development pool or a source/configuration-bound candidate approval')
    built=verify_build()
    approved=None
    if candidate_approval is not None:
        from .candidate import validate_approval,verify_pool
        approved=validate_approval(config,built,candidate_approval)
    aws.guard()
    if approved is not None:verify_pool(config,aws,approved)
    foundation=Foundation(config,aws)
    # Both directories belong to the consumer. Fail before provisioning Auth when
    # the required business-name/audit destinations are absent.
    for name in (config['resources']['clientDirectory']['tableName'],config['resources']['auditTable']):
        aws.call('dynamodb','describe-table',{'TableName':name})
    sending=None
    if config['email']['provider']=='mailgun':
        metadata=aws.call('secretsmanager','describe-secret',{'SecretId':config['email']['apiKeySecretName']})
        require(not metadata.get('DeletedDate') and any('AWSCURRENT'in s for s in metadata.get('VersionIdsToStages',{}).values()),'Mailgun sending secret is unavailable')
        sending=metadata['ARN']
    else:
        identities=set()
        for sender in {app['senderIdentity'] for app in config['applications']}:
            labels=sender.rsplit('@',1)[1].split('.')
            candidates=[sender]+['.'.join(labels[i:])for i in range(len(labels)-1)]
            verified=aws.call('ses','get-identity-verification-attributes',{'Identities':candidates}).get('VerificationAttributes',{})
            identity=next((i for i in candidates if verified.get(i,{}).get('VerificationStatus')=='Success'),None)
            require(identity is not None,'Brand SES sender has no verified email/domain identity')
            identities.add(identity)
    tables=foundation.tables();pool=foundation.pool(approved['target']['poolId']if approved else None)
    if approved is not None:require(pool['poolId']==approved['target']['poolId'],'Candidate pool changed during reconciliation')
    client_ids=clients(aws,config,pool['poolId']);stores=reconcile(config,aws);api_id=api(aws,config)
    secret=foundation.secret(config['resources']['originSecretName'])
    if not secret['configured']:
        aws.call('secretsmanager','put-secret-value',{'SecretId':secret['arn'],'SecretString':secrets.token_urlsafe(32)})
    runtime=runtime_config(config,pool['poolId'],client_ids,stores,api_id,secret['arn'],sending)
    issuer=f'https://cognito-idp.{config["aws"]["region"]}.amazonaws.com/{pool["poolId"]}'
    with urllib.request.urlopen(issuer+'/.well-known/jwks.json',timeout=10)as r:jwks=json.load(r)
    require(jwks.get('keys'),'Cognito JWKS is empty')
    functions={};artifact_hashes={};plan=build_plan(config);account=config['aws']['accountId'];region=config['aws']['region']
    auth_arn=tables['auth']['tableArn'];exchange_arn=tables['exchangeCodes']['tableArn'];table_arn=lambda n:f'arn:aws:dynamodb:{region}:{account}:table/{n}'
    email_permissions=([allow(['secretsmanager:GetSecretValue'],[sending])]if sending else
        [allow(['ses:SendEmail'],[f'arn:aws:ses:{region}:{account}:identity/{i}' for i in sorted(identities)])])
    for entry in plan['lambdas']:
        name=entry['name'];binary=entry['binary'];log=f'/aws/lambda/{name}'
        group=absent(aws,'logs','describe-log-groups',{'logGroupNamePrefix':log},{'ResourceNotFoundException'})
        exact=[] if group is None else[g for g in group.get('logGroups',[])if g['logGroupName']==log]
        if not exact:aws.call('logs','create-log-group',{'logGroupName':log,'tags':tags(config)})
        else:
            log_arn=exact[0].get('logGroupArn')or exact[0]['arn'].removesuffix(':*')
            owned(aws.call('logs','list-tags-for-resource',{'resourceArn':log_arn}).get('tags'),tags(config),log)
        aws.call('logs','put-retention-policy',{'logGroupName':log,'retentionInDays':30})
        statements=[allow(['logs:CreateLogStream','logs:PutLogEvents'],[f'arn:aws:logs:{region}:{account}:log-group:{log}:*']),allow(['secretsmanager:GetSecretValue'],[secret['arn']])]
        if binary!='origin-authorizer':
            statements += [allow(['dynamodb:GetItem','dynamodb:PutItem','dynamodb:UpdateItem','dynamodb:DeleteItem','dynamodb:Query','dynamodb:Scan','dynamodb:ConditionCheckItem'],[auth_arn,auth_arn+'/index/*']),
                allow(['dynamodb:PutItem'],[table_arn(config['resources']['auditTable'])]),*email_permissions]
        if binary=='auth-api':
            statements +=[allow(['dynamodb:PutItem','dynamodb:DeleteItem'],[exchange_arn]),allow(['dynamodb:GetItem'],[table_arn(config['resources']['clientDirectory']['tableName'])]),
                allow(['cognito-idp:ListUsers','cognito-idp:AdminCreateUser','cognito-idp:AdminGetUser','cognito-idp:AdminUpdateUserAttributes','cognito-idp:AdminSetUserPassword','cognito-idp:AdminUserGlobalSignOut'],[pool['poolArn']]),
                allow(['verifiedpermissions:IsAuthorized'],sorted({s['policyStoreArn']for s in stores.values()}))]
        role_arn=role(aws,config,config['resources']['rolePrefix']+'-'+binary,statements)
        path,digest=package(binary,runtime,jwks);artifact_hashes[binary]=digest;functions[binary]=lambda_function(aws,config,name,role_arn,path,digest)
    trigger=config['resources']['triggerFunction'];permission(aws,trigger,'AuthenticationCognito','cognito-idp.amazonaws.com',pool['poolArn'],account)
    current=aws.call('cognito-idp','describe-user-pool',{'UserPoolId':pool['poolId']})['UserPool']
    desired=build_plan(config)['cognito']['triggers'];existing=deepcopy(current.get('LambdaConfig',{}))
    for key,value in desired.items():
        old=existing.get(key)
        malformed=deepcopy(value)
        if isinstance(malformed,str):malformed=malformed.replace(':function:',':function/',1)
        else:malformed['LambdaArn']=malformed['LambdaArn'].replace(':function:',':function/',1)
        require(old in (None,value,malformed),'Refusing to replace an unrelated Cognito trigger')
    legacy=existing.get('PreTokenGeneration');trigger_arn=functions['auth-triggers']
    require(legacy in (None,trigger_arn,trigger_arn.replace(':function:',':function/',1)),'Refusing unrelated legacy pre-token binding')
    if any(existing.get(k)!=v for k,v in desired.items()):
        existing.pop('PreTokenGeneration',None)
        existing.update(desired);aws.call('cognito-idp','update-user-pool',pool_update(current,pool['poolId'],LambdaConfig=existing))
    routes(aws,config,api_id,functions)
    endpoint(aws,config,api_id,secret['arn'])
    receipt={'sourceSha256':built['sourceSha256'],'configurationSha256':hashlib.sha256(json.dumps(config,sort_keys=True).encode()).hexdigest(),'artifactSha256':artifact_hashes,'poolId':pool['poolId'],'clients':client_ids,'stores':stores,'apiId':api_id,'functions':functions,'tables':tables,
        'accountId':account,'region':region,'runtimeConfig':runtime,'liveFlowAcceptance':False}
    if approved is not None:receipt['candidateApproval']=approved
    (PRIVATE/'applied.json').write_text(json.dumps(receipt,indent=2)+'\n')
    verify(config,aws,receipt)
    return receipt


def routes(aws,config,api_id,functions):
    region=config['aws']['region'];account=config['aws']['accountId']
    integrations=aws.call('apigatewayv2','get-integrations',{'ApiId':api_id}).get('Items',[])
    desired={'IntegrationType':'AWS_PROXY','IntegrationUri':functions['auth-api'],'PayloadFormatVersion':'2.0','TimeoutInMillis':30000}
    matches=[i for i in integrations if i.get('IntegrationUri')==functions['auth-api']]
    require(len(matches)<=1,'Ambiguous Authentication API integration')
    if matches:
        integration=matches[0]
        require(all(integration.get(k)==v for k,v in desired.items()),'Existing Authentication integration differs')
    else:integration=aws.call('apigatewayv2','create-integration',{'ApiId':api_id,**desired})
    auths=aws.call('apigatewayv2','get-authorizers',{'ApiId':api_id}).get('Items',[])
    desired_auth={'Name':'AuthenticationOrigin','AuthorizerType':'REQUEST','AuthorizerPayloadFormatVersion':'2.0',
        'EnableSimpleResponses':True,'AuthorizerResultTtlInSeconds':0,'IdentitySource':['$request.header.x-auth-origin'],
        'AuthorizerUri':f'arn:aws:apigateway:{region}:lambda:path/2015-03-31/functions/{functions["origin-authorizer"]}/invocations'}
    matches=[a for a in auths if a.get('Name')==desired_auth['Name']]
    require(len(matches)<=1,'Ambiguous origin authorizer')
    if matches:
        authorizer=matches[0]
        require(all(authorizer.get(k)==v for k,v in desired_auth.items()),'Existing origin authorizer differs')
    else:authorizer=aws.call('apigatewayv2','create-authorizer',{'ApiId':api_id,**desired_auth})
    current=aws.call('apigatewayv2','get-routes',{'ApiId':api_id}).get('Items',[])
    keys={'ANY /auth/{proxy+}','OPTIONS /auth/{proxy+}'}
    require(all(r['RouteKey'] in keys for r in current),'Unexpected route in the Authentication-owned API')
    for key in sorted(keys):
        target={'RouteKey':key,'Target':'integrations/'+integration['IntegrationId'],
                'AuthorizationType':'NONE' if key.startswith('OPTIONS')else'CUSTOM'}
        if target['AuthorizationType']=='CUSTOM':target['AuthorizerId']=authorizer['AuthorizerId']
        match=[r for r in current if r['RouteKey']==key]
        require(len(match)<=1,'Duplicate API route')
        if match:require(all(match[0].get(k)==v for k,v in target.items()),'Existing Authentication route differs')
        else:aws.call('apigatewayv2','create-route',{'ApiId':api_id,**target})
    permission(aws,config['resources']['apiFunction'],'AuthenticationHttp','apigateway.amazonaws.com',f'arn:aws:execute-api:{region}:{account}:{api_id}/*/*/auth/*',account)
    permission(aws,config['resources']['originFunction'],'AuthenticationOrigin','apigateway.amazonaws.com',f'arn:aws:execute-api:{region}:{account}:{api_id}/authorizers/{authorizer["AuthorizerId"]}',account)


def dns_record(aws,zone,record):
    found=aws.call('route53','list-resource-record-sets',{'HostedZoneId':zone,'StartRecordName':record['Name'],'StartRecordType':record['Type'],'MaxItems':'1'}).get('ResourceRecordSets',[])
    exact=[r for r in found if r['Name'].rstrip('.')==record['Name'].rstrip('.')and r['Type']==record['Type']]
    if exact:
        actual=exact[0]
        # DNS records have no ownership tags; an existing different value requires
        # an explicit operator decision instead of taking over the name.
        def target(value):
            alias=deepcopy(value.get('AliasTarget'))
            if alias:alias['DNSName']=alias['DNSName'].lower().rstrip('.')
            records=deepcopy(value.get('ResourceRecords'))
            if records and value['Type']=='CNAME':records=[{'Value':entry['Value'].lower().rstrip('.')}for entry in records]
            return records,alias
        require(target(actual)==target(record),'Existing DNS target differs; refusing takeover')
        return
    aws.call('route53','change-resource-record-sets',{'HostedZoneId':zone,'ChangeBatch':{'Changes':[{'Action':'CREATE','ResourceRecordSet':record}]}})


def certificate(aws,config):
    host=config['hosting']['apiHostname'];zone=config['hosting']['hostedZoneId'];matches=[];token=None
    while True:
        r=aws.call('acm','list-certificates',{'CertificateStatuses':['PENDING_VALIDATION','ISSUED'],**({'NextToken':token}if token else{})})
        matches +=[c for c in r.get('CertificateSummaryList',[])if c['DomainName']==host];token=r.get('NextToken')
        if not token:break
    require(len(matches)<=1,'Ambiguous API certificate')
    if matches:
        arn=matches[0]['CertificateArn'];owned(aws.call('acm','list-tags-for-certificate',{'CertificateArn':arn}).get('Tags'),tags(config),'API certificate')
    else:
        arn=aws.call('acm','request-certificate',{'DomainName':host,'ValidationMethod':'DNS',
            'IdempotencyToken':hashlib.sha256((config['ownerId']+host).encode()).hexdigest()[:32],
            'Tags':[{'Key':k,'Value':v}for k,v in tags(config).items()]})['CertificateArn']
    cert=until(lambda:aws.call('acm','describe-certificate',{'CertificateArn':arn})['Certificate'],
        lambda c:c.get('Status')=='ISSUED'or all('ResourceRecord'in o for o in c.get('DomainValidationOptions',[]))and bool(c.get('DomainValidationOptions')),'Certificate validation record')
    for option in cert.get('DomainValidationOptions',[]):
        r=option.get('ResourceRecord')
        if r:dns_record(aws,zone,{'Name':r['Name'],'Type':r['Type'],'TTL':300,'ResourceRecords':[{'Value':r['Value']}]})
    until(lambda:aws.call('acm','describe-certificate',{'CertificateArn':arn})['Certificate'],lambda c:c.get('Status')=='ISSUED','Certificate issuance',attempts=200)
    return arn


def cloudfront_policy(aws,kind,name,spec):
    field='CachePolicy'if kind=='cache'else'OriginRequestPolicy';plural=field+'List';items=[];marker=None
    while True:
        r=aws.call('cloudfront','list-'+kind+'-policies',{'Type':'custom',**({'Marker':marker}if marker else{})})[plural]
        items +=r.get('Items',[]);marker=r.get('NextMarker')
        if not marker:break
    matches=[i[field]for i in items if i[field][field+'Config']['Name']==name]
    require(len(matches)<=1,'Ambiguous CloudFront policy')
    desired={'Name':name,**spec}
    if matches:
        current=aws.call('cloudfront','get-'+kind+'-policy-config',{'Id':matches[0]['Id']})
        require(current[field+'Config'].get('Comment')==spec['Comment'],'CloudFront policy name is unowned')
        if current[field+'Config']!=desired:
            aws.call('cloudfront','update-'+kind+'-policy',{'Id':matches[0]['Id'],'IfMatch':current['ETag'],field+'Config':desired})
        return matches[0]['Id']
    return aws.call('cloudfront','create-'+kind+'-policy',{field+'Config':desired})[field]['Id']


def endpoint(aws,config,api_id,secret_arn):
    hosting=config['hosting'];host=hosting['apiHostname'];zone=hosting['hostedZoneId']
    z=aws.call('route53','get-hosted-zone',{'Id':zone})['HostedZone']
    require(not z.get('Config',{}).get('PrivateZone')and host.endswith('.'+z['Name'].rstrip('.')),'API DNS zone does not own the public hostname')
    arn=certificate(aws,config)
    existing=absent(aws,'apigatewayv2','get-domain-name',{'DomainName':host},{'NotFoundException'})
    if existing:
        owned(existing.get('Tags'),tags(config),'API custom domain')
        require(any(d.get('CertificateArn')==arn and d.get('EndpointType')=='REGIONAL'for d in existing['DomainNameConfigurations']),'API custom-domain certificate differs')
        domain=existing
    else:
        domain=aws.call('apigatewayv2','create-domain-name',{'DomainName':host,'DomainNameConfigurations':[{'CertificateArn':arn,'EndpointType':'REGIONAL','SecurityPolicy':'TLS_1_2'}],'Tags':tags(config)})
    target=next(d for d in domain['DomainNameConfigurations']if d.get('EndpointType')=='REGIONAL')
    mappings=aws.call('apigatewayv2','get-api-mappings',{'DomainName':host}).get('Items',[])
    require(len(mappings)<=1,'Unexpected API domain mappings')
    if mappings:require(mappings[0]['ApiId']==api_id and mappings[0]['Stage']=='$default'and not mappings[0].get('ApiMappingKey'),'Existing API mapping differs')
    else:aws.call('apigatewayv2','create-api-mapping',{'DomainName':host,'ApiId':api_id,'Stage':'$default'})
    dns_record(aws,zone,{'Name':host,'Type':'A','AliasTarget':{'DNSName':target['ApiGatewayDomainName'],'HostedZoneId':target['HostedZoneId'],'EvaluateTargetHealth':False}})
    owner='Shared Authentication '+config['ownerId'];name=config['project']+'-'+config['environment']+'-Authentication'
    cache=cloudfront_policy(aws,'cache',name+'-NoCache',{'Comment':owner,'DefaultTTL':0,'MaxTTL':0,'MinTTL':0,'ParametersInCacheKeyAndForwardedToOrigin':{
        'EnableAcceptEncodingGzip':False,'EnableAcceptEncodingBrotli':False,'HeadersConfig':{'HeaderBehavior':'none'},'CookiesConfig':{'CookieBehavior':'none'},'QueryStringsConfig':{'QueryStringBehavior':'none'}}})
    origin_request=cloudfront_policy(aws,'origin-request',name+'-Forward',{'Comment':owner,'HeadersConfig':{'HeaderBehavior':'allExcept','Headers':{'Quantity':1,'Items':['host']}},
        'CookiesConfig':{'CookieBehavior':'all'},'QueryStringsConfig':{'QueryStringBehavior':'all'}})
    secret=aws.call('secretsmanager','get-secret-value',{'SecretId':secret_arn})['SecretString']
    require(len(secret)==43 and all(c.isalnum()or c in '_-'for c in secret),'Origin credential shape differs')
    expected_hosts={urlsplit(o).hostname for a in config['applications']for o in a['origins']} | {urlsplit(hosting['publicApiOrigin']).hostname}
    configurations=[];aliases=set()
    for distribution in hosting['cloudFrontDistributionIds']:
        current=aws.call('cloudfront','get-distribution-config',{'Id':distribution})
        current_hosts=set(current['DistributionConfig'].get('Aliases',{}).get('Items',[]))
        require(bool(current_hosts&expected_hosts),'Configured distribution serves none of the consuming applications')
        aliases.update(current_hosts);configurations.append((distribution,current))
    require(expected_hosts.issubset(aliases),'A consuming application origin has no configured CloudFront distribution')
    origin_id=name+'-Origin'
    desired_origin={'Id':origin_id,'DomainName':host,'OriginPath':'','CustomHeaders':{'Quantity':1,'Items':[{'HeaderName':'x-auth-origin','HeaderValue':secret}]},
        'CustomOriginConfig':{'HTTPPort':80,'HTTPSPort':443,'OriginProtocolPolicy':'https-only','OriginSslProtocols':{'Quantity':1,'Items':['TLSv1.2']},'OriginReadTimeout':30,'OriginKeepaliveTimeout':5},
        'ConnectionAttempts':3,'ConnectionTimeout':10,'OriginShield':{'Enabled':False}}
    desired_behavior={'PathPattern':'/auth/*','TargetOriginId':origin_id,'ViewerProtocolPolicy':'https-only','AllowedMethods':{'Quantity':7,'Items':['GET','HEAD','OPTIONS','PUT','PATCH','POST','DELETE'],
        'CachedMethods':{'Quantity':2,'Items':['GET','HEAD']}},'Compress':False,'SmoothStreaming':False,'CachePolicyId':cache,'OriginRequestPolicyId':origin_request,
        'LambdaFunctionAssociations':{'Quantity':0},'FunctionAssociations':{'Quantity':0},'FieldLevelEncryptionId':'','TrustedSigners':{'Enabled':False,'Quantity':0},'TrustedKeyGroups':{'Enabled':False,'Quantity':0}}
    for distribution,current in configurations:
        previous=current['DistributionConfig'];desired=deepcopy(previous)
        origins=desired['Origins'].setdefault('Items',[]);matches=[o for o in origins if o['Id']==origin_id]
        require(len(matches)<=1,'Duplicate Auth origin')
        if matches:
            require(matches[0]['DomainName']==host,'Existing Auth origin points elsewhere')
            index=origins.index(matches[0]);origins[index]=desired_origin
        else:origins.append(desired_origin)
        desired['Origins']['Quantity']=len(origins)
        behaviors=desired.setdefault('CacheBehaviors',{'Quantity':0}).setdefault('Items',[]);matches=[b for b in behaviors if b['PathPattern']=='/auth/*']
        require(len(matches)<=1,'Duplicate Auth path behavior')
        if matches:
            require(matches[0]['TargetOriginId']==origin_id,'Existing /auth/* belongs to another origin')
            behaviors[behaviors.index(matches[0])]=desired_behavior
        else:behaviors.insert(0,desired_behavior)
        desired['CacheBehaviors']['Quantity']=len(behaviors)
        if desired!=previous:aws.call('cloudfront','update-distribution',{'Id':distribution,'IfMatch':current['ETag'],'DistributionConfig':desired})
        until(lambda:aws.call('cloudfront','get-distribution',{'Id':distribution})['Distribution'],lambda d:d['Status']=='Deployed','CloudFront deployment',attempts=240)


def verify(config,aws,receipt):
    aws.guard();require(receipt.get('configurationSha256')==hashlib.sha256(json.dumps(config,sort_keys=True).encode()).hexdigest(),'Configuration changed since deployment')
    require(receipt['accountId']==config['aws']['accountId']and receipt['region']==config['aws']['region'],'Deployment receipt target differs')
    for logical,table in build_plan(config)['tables'].items():
        actual=aws.call('dynamodb','describe-table',{'TableName':table['create']['TableName']})['Table']
        require(actual.get('DeletionProtectionEnabled')is True,'DynamoDB deletion protection missing')
        require(actual.get('KeySchema')==table['create']['KeySchema'],'DynamoDB key schema differs')
        projection=lambda i:{'IndexName':i['IndexName'],'KeySchema':i['KeySchema'],'Projection':i['Projection']}
        require(sorted(map(projection,actual.get('GlobalSecondaryIndexes',[])),key=lambda i:i['IndexName'])==sorted(map(projection,table['create'].get('GlobalSecondaryIndexes',[])),key=lambda i:i['IndexName']),'DynamoDB lookup indexes differ')
        if 'StreamSpecification' in table['create']:
            require(actual.get('StreamSpecification')==table['create']['StreamSpecification'] and actual.get('LatestStreamArn')==receipt['tables'][logical]['streamArn'],'Auth audit stream differs')
        backup=aws.call('dynamodb','describe-continuous-backups',{'TableName':actual['TableName']})['ContinuousBackupsDescription']['PointInTimeRecoveryDescription']
        require(backup.get('PointInTimeRecoveryStatus')=='ENABLED'and backup.get('RecoveryPeriodInDays')==35,'DynamoDB PITR differs')
        ttl=aws.call('dynamodb','describe-time-to-live',{'TableName':actual['TableName']})['TimeToLiveDescription']
        require(ttl.get('AttributeName')=='ttl'and ttl.get('TimeToLiveStatus')in('ENABLED','ENABLING'),'DynamoDB TTL differs')
    pool=aws.call('cognito-idp','describe-user-pool',{'UserPoolId':receipt['poolId']})['UserPool']
    owned(pool.get('UserPoolTags'),tags(config),'Cognito pool')
    require(pool.get('Name')==config['resources']['userPool']and pool.get('UserPoolTier')=='ESSENTIALS','Pool name/tier differs')
    require(not pool.get('UsernameAttributes')and pool.get('AliasAttributes')==['email']and not pool.get('AutoVerifiedAttributes'),'Pool email alias contract differs')
    require(all(not a.get('Required')or a['Name']=='sub'for a in pool.get('SchemaAttributes',[])),'Pool requires contact attributes')
    require(all(pool.get('LambdaConfig',{}).get(k)==v for k,v in build_plan(config)['cognito']['triggers'].items()),'Cognito trigger binding differs')
    for app in config['applications']:
        c=aws.call('cognito-idp','describe-user-pool-client',{'UserPoolId':receipt['poolId'],'ClientId':receipt['clients'][app['id']]})['UserPoolClient']
        require(client_matches(c,client_plan(config,app)),'Cognito client contract differs')
    for entry in build_plan(config)['lambdas']:
        f=aws.call('lambda','get-function',{'FunctionName':entry['name']})
        owned(f.get('Tags'),tags(config),entry['name'])
        require(f['Configuration'].get('CodeSha256')==receipt['artifactSha256'][entry['binary']],'Lambda code hash differs from the applied artifact')
        require(f['Configuration'].get('Runtime')=='provided.al2023'and f['Configuration'].get('Architectures')==['arm64'],'Lambda is not native Rust ARM64')
    return {'resourceReadback':True,'liveFlowAcceptance':False,'poolId':receipt['poolId']}
