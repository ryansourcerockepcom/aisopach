"""Disposable consumer hosting under test.auxilar.com, never production resources.

The consumer deploy is the ordinary deploy.py apply/verify CLI, with no mocked
services, skipped stages or alternate verifier. Every created target is recorded.
"""
from copy import deepcopy
from pathlib import Path
import hashlib,json,mimetypes,os,shutil,subprocess,time,urllib.request,uuid
from .acceptance import DIRECTORY,PREFIX,ACCOUNT,REGION,PROFILE,component_plan
from .aws import Aws,absent,owned
from .config import require,tags,validate
from .foundation import Foundation
from .release import dns_record,until
from .artifacts import ROOT,PRIVATE,verify_build
ZONE='Z069520516EEPGR6REPF3';DOMAIN='test.auxilar.com'
HOSTS=['one.'+DOMAIN,'two.'+DOMAIN,'auth.'+DOMAIN]

def save(name,value):
    path=DIRECTORY/name;path.write_text(json.dumps(value,indent=2)+'\n');path.chmod(0o600)
def read(name):return json.loads((DIRECTORY/name).read_text())
def configuration():
    c=read('config.json')
    require(c['project']==PREFIX and c['aws']=={'profile':PROFILE,'accountId':ACCOUNT,'region':REGION},'Consumer acceptance target differs')
    require(c['hosting']['apiHostname']=='api.'+DOMAIN and c['hosting']['hostedZoneId']==ZONE and c['hosting']['publicApiOrigin']=='https://auth.'+DOMAIN,'Consumer acceptance escaped approved test subdomain')
    return validate(c)
def prepare():
    DIRECTORY.mkdir(exist_ok=True,parents=True,mode=0o700)
    if (DIRECTORY/'config.json').exists():return configuration()
    c=json.loads((ROOT/'project.example.json').read_text());c.update(exampleOnly=False,project=PREFIX,ownerId=str(uuid.uuid4()))
    c['aws']={'profile':PROFILE,'accountId':ACCOUNT,'region':REGION};c['resources']={key:({**value,'tableName':PREFIX+value['tableName'].removeprefix('example-dev')}if key=='clientDirectory'else PREFIX+value.removeprefix('example-dev')) for key,value in c['resources'].items()};c['resources']['userPool']=PREFIX;c['resources']['rolePrefix']=PREFIX
    c['hosting']={'apiHostname':'api.'+DOMAIN,'publicApiOrigin':'https://auth.'+DOMAIN,'hostedZoneId':ZONE,'cloudFrontDistributionIds':['PENDING']}
    c['resources']['clientDirectory'].update(tableName=PREFIX+'-Platform-Client',partitionKeyAttribute='pk',partitionKeyValueTemplate='CLIENT#{id}',sortKeyAttribute='sk',sortKeyValue='ACCOUNT#PROFILE',displayNamePath='data.displayName')
    c['email']={'provider':'mailgun','apiKeySecretName':'auxilar-mailgun-api','apiRegion':'us'}
    first=c['applications'][0];first['name']='Admin Portal';first.update(clientName=PREFIX+'-web-one',vendor=PREFIX+'-one',rpId=HOSTS[0],origins=['https://'+HOSTS[0]],callbackUrls=['https://'+HOSTS[0]+'/callback'],senderIdentity='verification@auxilar.com');first['loginBranding']['displayName']='Temporary Brand One'
    second=deepcopy(first);second.update(id='portal-two',clientName=PREFIX+'-web-two',vendor=PREFIX+'-two',rpId=HOSTS[1],origins=['https://'+HOSTS[1]],callbackUrls=['https://'+HOSTS[1]+'/callback'],senderIdentity='verification+shared-tools-temp@auxilar.com');second['loginBranding'].update(displayName='Temporary Brand Two',primaryColor='#006644');client=deepcopy(first);client.update(id='client-app',name='Client Portal');c['applications']=[first,client,second]
    first.update(managedClientApplications=[first['id']],clientDirectoryConditions=[{'path':c['resources']['clientDirectory']['displayNamePath'],'equals':'Shared Tools acceptance fixture'}])
    client.update(managedClientApplications=[],clientDirectoryConditions=[])
    second.update(managedClientApplications=[second['id']],clientDirectoryConditions=[{'path':c['resources']['clientDirectory']['displayNamePath'],'equals':'Shared Tools acceptance fixture'}])
    save('config.json',c);save('hosting.json',{'ownerId':c['ownerId'],'accountId':ACCOUNT,'region':REGION,'dnsRecords':[]})
    return configuration()
def dns_records(a):
    rows=[];start={}
    while True:
        page=a.call('route53','list-resource-record-sets',{'HostedZoneId':ZONE,**start});rows+=page['ResourceRecordSets']
        if not page.get('IsTruncated'):return rows
        start={'StartRecordName':page['NextRecordName'],'StartRecordType':page['NextRecordType'],**({'StartRecordIdentifier':page['NextRecordIdentifier']}if 'NextRecordIdentifier'in page else {})}
def in_scope(name):return name.rstrip('.')==DOMAIN or name.rstrip('.').endswith('.'+DOMAIN)
def hosting():
    c=prepare();a=Aws(c);a.guard();h=read('hosting.json');require(h['ownerId']==c['ownerId'],'Hosting receipt owner differs')
    zone=a.call('route53','get-hosted-zone',{'Id':ZONE})['HostedZone'];require(zone['Name']=='auxilar.com.' and not zone['Config']['PrivateZone'],'Approved public Auxilar zone differs')
    if not h.get('preflight'):
        require(not [r for r in dns_records(a) if in_scope(r['Name'])],'Existing test.auxilar.com records require ownership review')
        h['preflight']=True;save('hosting.json',h)
    # Consumer-owned business tables, required before the module's ordinary apply.
    plan=component_plan(c);tables={k:v for k,v in plan['tables'].items() if k in ('directory','audit')}
    h['businessTables']=Foundation(c,a,plan={'tables':tables}).tables();save('hosting.json',h)
    if not h.get('certificate'):
        h['certificate']=a.call('acm','request-certificate',{'DomainName':DOMAIN,'SubjectAlternativeNames':['*.'+DOMAIN],'ValidationMethod':'DNS','IdempotencyToken':hashlib.sha256(c['ownerId'].encode()).hexdigest()[:32],'Tags':[{'Key':k,'Value':v}for k,v in tags(c).items()]},region='us-east-1')['CertificateArn'];save('hosting.json',h)
    owned(a.call('acm','list-tags-for-certificate',{'CertificateArn':h['certificate']},region='us-east-1')['Tags'],tags(c),'Consumer certificate')
    cert=until(lambda:a.call('acm','describe-certificate',{'CertificateArn':h['certificate']},region='us-east-1')['Certificate'],lambda cert:bool(cert.get('DomainValidationOptions')) and all('ResourceRecord'in option for option in cert['DomainValidationOptions']),'Consumer certificate validation record')
    for option in cert['DomainValidationOptions']:
        r=option['ResourceRecord'];record={'Name':r['Name'],'Type':r['Type'],'TTL':300,'ResourceRecords':[{'Value':r['Value']}]};require(in_scope(record['Name']),'Certificate DNS escaped test scope');dns_record(a,ZONE,record)
        if record not in h['dnsRecords']:h['dnsRecords'].append(record);save('hosting.json',h)
    until(lambda:a.call('acm','describe-certificate',{'CertificateArn':h['certificate']},region='us-east-1')['Certificate'],lambda cert:cert['Status']=='ISSUED','Consumer certificate issuance',attempts=200)
    bucket=PREFIX+'-'+ACCOUNT+'-portal'
    if not h.get('bucket'):
        require(not any(b['Name']==bucket for b in a.call('s3api','list-buckets',{})['Buckets']),'Existing consumer bucket is not adopted')
        a.call('s3api','create-bucket',{'Bucket':bucket,'CreateBucketConfiguration':{'LocationConstraint':REGION}});h['bucket']=bucket;save('hosting.json',h)
        a.call('s3api','put-bucket-tagging',{'Bucket':bucket,'Tagging':{'TagSet':[{'Key':k,'Value':v}for k,v in tags(c).items()]}})
        a.call('s3api','put-public-access-block',{'Bucket':bucket,'PublicAccessBlockConfiguration':{key:True for key in ['BlockPublicAcls','IgnorePublicAcls','BlockPublicPolicy','RestrictPublicBuckets']}})
    owned(a.call('s3api','get-bucket-tagging',{'Bucket':bucket})['TagSet'],tags(c),bucket)
    if not h.get('oac'):
        h['oac']=a.call('cloudfront','create-origin-access-control',{'OriginAccessControlConfig':{'Name':PREFIX+'-portal','Description':c['ownerId'],'SigningProtocol':'sigv4','SigningBehavior':'always','OriginAccessControlOriginType':'s3'}})['OriginAccessControl']['Id'];save('hosting.json',h)
    managed=a.call('cloudfront','list-cache-policies',{'Type':'managed'})['CachePolicyList'].get('Items',[])
    disabled=[entry['CachePolicy'] for entry in managed if entry['CachePolicy']['CachePolicyConfig']['Name']=='Managed-CachingDisabled']
    require(len(disabled)==1 and all(disabled[0]['CachePolicyConfig'][field]==0 for field in ('DefaultTTL','MinTTL','MaxTTL')),'Managed caching-disabled policy is unavailable')
    if not h.get('distribution'):
        distribution={'CallerReference':c['ownerId'],'Aliases':{'Quantity':len(HOSTS),'Items':HOSTS},'DefaultRootObject':'index.html','Origins':{'Quantity':1,'Items':[{'Id':'portal','DomainName':bucket+'.s3.'+REGION+'.amazonaws.com','S3OriginConfig':{'OriginAccessIdentity':''},'OriginAccessControlId':h['oac']}]},'DefaultCacheBehavior':{'TargetOriginId':'portal','ViewerProtocolPolicy':'redirect-to-https','AllowedMethods':{'Quantity':2,'Items':['GET','HEAD'],'CachedMethods':{'Quantity':2,'Items':['GET','HEAD']}},'CachePolicyId':disabled[0]['Id'],'Compress':True,'TrustedSigners':{'Enabled':False,'Quantity':0},'TrustedKeyGroups':{'Enabled':False,'Quantity':0}},'Comment':PREFIX+' '+c['ownerId'],'Enabled':True,'PriceClass':'PriceClass_100','ViewerCertificate':{'ACMCertificateArn':h['certificate'],'SSLSupportMethod':'sni-only','MinimumProtocolVersion':'TLSv1.2_2021'},'HttpVersion':'http2','IsIPV6Enabled':True}
        d=a.call('cloudfront','create-distribution-with-tags',{'DistributionConfigWithTags':{'DistributionConfig':distribution,'Tags':{'Items':[{'Key':k,'Value':v}for k,v in tags(c).items()]}}})['Distribution'];h.update(distribution=d['Id'],distributionArn=d['ARN'],distributionDomain=d['DomainName']);save('hosting.json',h)
    owned(a.call('cloudfront','list-tags-for-resource',{'Resource':h['distributionArn']})['Tags']['Items'],tags(c),'Consumer distribution')
    a.call('s3api','put-bucket-policy',{'Bucket':bucket,'Policy':json.dumps({'Version':'2012-10-17','Statement':[{'Effect':'Allow','Principal':{'Service':'cloudfront.amazonaws.com'},'Action':'s3:GetObject','Resource':'arn:aws:s3:::'+bucket+'/*','Condition':{'StringEquals':{'AWS:SourceArn':h['distributionArn']}}}]})})
    for host in HOSTS:
        record={'Name':host,'Type':'A','AliasTarget':{'DNSName':h['distributionDomain'],'HostedZoneId':'Z2FDTNDATAQYW2','EvaluateTargetHealth':False}};dns_record(a,ZONE,record)
        if record not in h['dnsRecords']:h['dnsRecords'].append(record);save('hosting.json',h)
    c['hosting']['cloudFrontDistributionIds']=[h['distribution']];save('config.json',c)
    until(lambda:a.call('cloudfront','get-distribution',{'Id':h['distribution']})['Distribution'],lambda d:d['Status']=='Deployed','Consumer distribution readiness',attempts=240)
    return {'prepared':True,'accountId':ACCOUNT,'hosts':HOSTS,'distributionId':h['distribution']}
def consumer_apply():
    c=configuration();a=Aws(c);a.guard();h=read('hosting.json');require(c['hosting']['cloudFrontDistributionIds']==[h['distribution']],'Consumer distribution differs')
    result=subprocess.run(['python3',str(ROOT/'deploy.py'),'apply','--config',str(DIRECTORY/'config.json'),'--approved-development-pool',PREFIX],capture_output=True,text=True,env={**os.environ,'AWS_PROFILE':PROFILE})
    require(result.returncode==0,'Consumer deploy.py apply failed: '+result.stderr[-2000:]);applied=json.loads(result.stdout);save('consumer-applied.json',applied)
    verify=subprocess.run(['python3',str(ROOT/'deploy.py'),'verify','--config',str(DIRECTORY/'config.json')],capture_output=True,text=True,env={**os.environ,'AWS_PROFILE':PROFILE})
    require(verify.returncode==0,'Consumer deploy.py verify failed: '+verify.stderr[-2000:]);proof=json.loads(verify.stdout);require(proof['resourceReadback'],'Consumer verifier did not pass');save('consumer-verify.json',proof)
    pool=a.call('cognito-idp','describe-user-pool',{'UserPoolId':applied['poolId']})['UserPool'];roles={key:a.call('lambda','get-function-configuration',{'FunctionName':arn})['Role'].split('/')[-1] for key,arn in applied['functions'].items()}
    resources={'accountId':ACCOUNT,'region':REGION,'ownerId':c['ownerId'],'pool':{'poolId':applied['poolId'],'poolArn':pool['Arn']},'tables':{**h['businessTables'],**applied['tables']},'clients':applied['clients'],'stores':applied['stores'],'functions':applied['functions'],'roles':roles,'artifactSha256':applied['artifactSha256'],'runtimeConfig':applied['runtimeConfig'],'sourceSha256':applied['sourceSha256'],'consumerDeployVerified':True};save('resources.json',resources);save('runtime.json',applied['runtimeConfig'])
    with urllib.request.urlopen('https://cognito-idp.'+REGION+'.amazonaws.com/'+applied['poolId']+'/.well-known/jwks.json',timeout=10)as response:save('jwks.json',json.load(response))
    save('readback.json',{'passed':True,'poolId':applied['poolId'],'nativeArtifacts':3,'tables':4,'accountId':ACCOUNT,'region':REGION,'authStreamArn':applied['tables']['auth']['streamArn'],'consumerApply':True,'consumerVerify':True})
    return {'passed':True,'consumerApply':True,'consumerVerify':True,'poolId':applied['poolId'],'sourceSha256':applied['sourceSha256']}

def snapshot_module(c,a,h):
    """Discover only exact planned names and owner-tagged resources after a partial apply."""
    from .config import table_plans
    from .permissions import pages
    functions={binary:f'arn:aws:lambda:{REGION}:{ACCOUNT}:function:'+c['resources'][field] for binary,field in [('auth-api','apiFunction'),('auth-triggers','triggerFunction'),('origin-authorizer','originFunction')]}
    tables=dict(h.get('businessTables',{}))
    for logical,plan in table_plans(c).items():
        actual=absent(a,'dynamodb','describe-table',{'TableName':plan['create']['TableName']},{'ResourceNotFoundException'})
        if actual:tables[logical]={'tableName':actual['Table']['TableName'],'tableArn':actual['Table']['TableArn']}
    pools=[];token=None
    while True:
        page=a.call('cognito-idp','list-user-pools',{'MaxResults':60,**({'NextToken':token}if token else{})});pools +=[p for p in page.get('UserPools',[])if p['Name']==PREFIX];token=page.get('NextToken')
        if not token:break
    require(len(pools)<=1,'Ambiguous temporary pool')
    stores={}
    for store in pages(a,'list-policy-stores',{},'policyStores'):
        if store.get('description') in {f'{PREFIX}-dev-Authentication-'+app['id']for app in c['applications']}:
            actual=a.call('verifiedpermissions','get-policy-store',{'policyStoreId':store['policyStoreId']});stores[store['policyStoreId']]={'policyStoreId':store['policyStoreId'],'policyStoreArn':actual['arn']}
    secret=absent(a,'secretsmanager','describe-secret',{'SecretId':c['resources']['originSecretName']},{'ResourceNotFoundException'})
    return {'accountId':ACCOUNT,'region':REGION,'ownerId':c['ownerId'],'pool':{'poolId':pools[0]['Id']if pools else None},'tables':tables,'stores':stores,'functions':functions,'roles':{binary:c['resources']['rolePrefix']+'-'+binary for binary in functions},'runtimeConfig':{'origin':{'originSecretArn':secret['ARN']if secret else c['resources']['originSecretName']}}}
def canonical_dns(record):
    value=deepcopy(record);value['Name']=value['Name'].lower().rstrip('.')
    if 'AliasTarget'in value:value['AliasTarget']['DNSName']=value['AliasTarget']['DNSName'].lower().rstrip('.')
    return value
def cleanup(*,abandon=False):
    from .acceptance import cleanup as module_cleanup
    from .aws import AwsError
    c=configuration();a=Aws(c);a.guard();h=read('hosting.json');require(h['ownerId']==c['ownerId'] and h['accountId']==ACCOUNT,'Hosting cleanup receipt differs')
    if not abandon:
        evidence=read('live-acceptance.json');require(evidence.get('passed')is True and evidence.get('v014',{}).get('passed')is True,'Consumer cleanup requires the final complete acceptance')
    # Resolve all ownership and DNS contracts before the first deletion.
    if h.get('distribution'):
        distribution=absent(a,'cloudfront','get-distribution-config',{'Id':h['distribution']},{'NoSuchDistribution'})
        if distribution:owned(a.call('cloudfront','list-tags-for-resource',{'Resource':h['distributionArn']})['Tags']['Items'],tags(c),'Temporary distribution')
    else:distribution=None
    bucket_state=absent(a,'s3api','get-bucket-tagging',{'Bucket':h['bucket']},{'NoSuchBucket'})if h.get('bucket')else None
    if bucket_state:owned(bucket_state['TagSet'],tags(c),'Temporary portal bucket')
    if h.get('oac'):
        oac=absent(a,'cloudfront','get-origin-access-control-config',{'Id':h['oac']},{'NoSuchOriginAccessControl'})
        if oac:require(oac['OriginAccessControlConfig']['Name']==PREFIX+'-portal' and oac['OriginAccessControlConfig']['Description']==c['ownerId'],'Foreign origin access control')
    else:oac=None
    certificates=[]
    if h.get('certificate'):certificates.append(('us-east-1',h['certificate']))
    token=None
    while True:
        page=a.call('acm','list-certificates',{'CertificateStatuses':['PENDING_VALIDATION','ISSUED','INACTIVE','EXPIRED','VALIDATION_TIMED_OUT','REVOKED','FAILED'],**({'NextToken':token}if token else{})})
        certificates +=[(REGION,cert['CertificateArn'])for cert in page.get('CertificateSummaryList',[])if cert['DomainName']==c['hosting']['apiHostname']];token=page.get('NextToken')
        if not token:break
    expected=list(h['dnsRecords'])
    existing_certificates=[]
    for region,arn in certificates:
        try:certificate_tags=a.call('acm','list-tags-for-certificate',{'CertificateArn':arn},region=region)['Tags']
        except AwsError as error:
            if error.code=='ResourceNotFoundException':continue
            raise
        existing_certificates.append((region,arn));owned(certificate_tags,tags(c),'Temporary certificate')
        cert=a.call('acm','describe-certificate',{'CertificateArn':arn},region=region)['Certificate']
        for option in cert.get('DomainValidationOptions',[]):
            record=option.get('ResourceRecord')
            if record:expected.append({'Name':record['Name'],'Type':record['Type'],'TTL':300,'ResourceRecords':[{'Value':record['Value']}]})
    domain=absent(a,'apigatewayv2','get-domain-name',{'DomainName':c['hosting']['apiHostname']},{'NotFoundException'})
    if domain:
        owned(domain.get('Tags'),tags(c),'Temporary API domain');target=next(d for d in domain['DomainNameConfigurations']if d['EndpointType']=='REGIONAL')
        expected.append({'Name':c['hosting']['apiHostname'],'Type':'A','AliasTarget':{'DNSName':target['ApiGatewayDomainName'],'HostedZoneId':target['HostedZoneId'],'EvaluateTargetHealth':False}})
    apis=a.call('apigatewayv2','get-apis',{'MaxResults':'500'}).get('Items',[]);apis=[api for api in apis if api['Name']==c['resources']['api']];require(len(apis)<=1,'Ambiguous temporary HTTP API')
    if apis:owned(a.call('apigatewayv2','get-api',{'ApiId':apis[0]['ApiId']}).get('Tags'),tags(c),'Temporary HTTP API')
    policies=[]
    for kind,field in [('cache','CachePolicy'),('origin-request','OriginRequestPolicy')]:
        rows=a.call('cloudfront','list-'+kind+'-policies',{'Type':'custom'})[field+'List'].get('Items',[])
        for row in rows:
            policy=row[field];conf=policy[field+'Config']
            if conf['Name']==PREFIX+'-dev-Authentication-'+('NoCache'if kind=='cache'else'Forward'):
                require(conf['Comment']=='Shared Authentication '+c['ownerId'],'Foreign named CloudFront policy');policies.append((kind,policy['Id']))
    allowed={json.dumps(canonical_dns(record),sort_keys=True)for record in expected}
    actual=[record for record in dns_records(a)if in_scope(record['Name'])]
    require(all(json.dumps(canonical_dns(record),sort_keys=True)in allowed for record in actual),'Unrecorded or changed DNS under test.auxilar.com; refusing teardown')
    # The original module cleanup owns its preflight and verifies every module target.
    resources=snapshot_module(c,a,h);save('resources-before-cleanup.json',read('resources.json')if(DIRECTORY/'resources.json').exists()else resources)
    if not (DIRECTORY/'resources.json').exists():save('resources.json',resources)
    deleted=[]
    if distribution and distribution['DistributionConfig']['Enabled']:
        conf=distribution['DistributionConfig'];conf['Enabled']=False;a.call('cloudfront','update-distribution',{'Id':h['distribution'],'IfMatch':distribution['ETag'],'DistributionConfig':conf})
    for record in actual:a.call('route53','change-resource-record-sets',{'HostedZoneId':ZONE,'ChangeBatch':{'Changes':[{'Action':'DELETE','ResourceRecordSet':record}]}});deleted.append({'kind':'dns','resource':record['Name']})
    module=module_cleanup(abandon=abandon)
    if distribution:
        until(lambda:a.call('cloudfront','get-distribution',{'Id':h['distribution']})['Distribution'],lambda d:d['Status']=='Deployed','Temporary distribution disable',attempts=240)
        current=a.call('cloudfront','get-distribution-config',{'Id':h['distribution']});a.call('cloudfront','delete-distribution',{'Id':h['distribution'],'IfMatch':current['ETag']});deleted.append({'kind':'distribution','resource':h['distribution']})
    if domain:
        for mapping in a.call('apigatewayv2','get-api-mappings',{'DomainName':c['hosting']['apiHostname']}).get('Items',[]):
            require(apis and mapping['ApiId']==apis[0]['ApiId'],'Foreign API domain mapping');a.call('apigatewayv2','delete-api-mapping',{'DomainName':c['hosting']['apiHostname'],'ApiMappingId':mapping['ApiMappingId']})
        a.call('apigatewayv2','delete-domain-name',{'DomainName':c['hosting']['apiHostname']});deleted.append({'kind':'api-domain','resource':c['hosting']['apiHostname']})
    for api in apis:a.call('apigatewayv2','delete-api',{'ApiId':api['ApiId']});deleted.append({'kind':'http-api','resource':api['ApiId']})
    for kind,pid in policies:
        current=a.call('cloudfront','get-'+kind+'-policy-config',{'Id':pid});a.call('cloudfront','delete-'+kind+'-policy',{'Id':pid,'IfMatch':current['ETag']});deleted.append({'kind':kind+'-policy','resource':pid})
    if oac:
        current=a.call('cloudfront','get-origin-access-control-config',{'Id':h['oac']});a.call('cloudfront','delete-origin-access-control',{'Id':h['oac'],'IfMatch':current['ETag']});deleted.append({'kind':'origin-access-control','resource':h['oac']})
    if bucket_state:
        while True:
            objects=a.call('s3api','list-objects-v2',{'Bucket':h['bucket'],'MaxKeys':1000}).get('Contents',[])
            if not objects:break
            a.call('s3api','delete-objects',{'Bucket':h['bucket'],'Delete':{'Objects':[{'Key':obj['Key']}for obj in objects],'Quiet':True}})
        a.call('s3api','delete-bucket',{'Bucket':h['bucket']});deleted.append({'kind':'bucket','resource':h['bucket']})
    for region,arn in existing_certificates:
        for attempt in range(200):
            try:a.call('acm','delete-certificate',{'CertificateArn':arn},region=region);break
            except AwsError as error:
                if error.code!='ResourceInUseException' or attempt==199:raise
                time.sleep(3)
        require(absent(a,'acm','describe-certificate',{'CertificateArn':arn},{'ResourceNotFoundException'})is None if region==REGION else absent_region_certificate(a,arn,region),'Temporary certificate still exists');deleted.append({'kind':'certificate','resource':arn})
    require(not [record for record in dns_records(a)if in_scope(record['Name'])],'Temporary DNS remains')
    if h.get('distribution'):require(absent(a,'cloudfront','get-distribution',{'Id':h['distribution']},{'NoSuchDistribution'})is None,'Temporary distribution remains')
    if h.get('bucket'):require(not any(bucket['Name']==h['bucket']for bucket in a.call('s3api','list-buckets',{})['Buckets']),'Temporary bucket remains')
    for api in apis:require(absent(a,'apigatewayv2','get-api',{'ApiId':api['ApiId']},{'NotFoundException'})is None,'Temporary HTTP API remains')
    if h.get('oac'):require(absent(a,'cloudfront','get-origin-access-control-config',{'Id':h['oac']},{'NoSuchOriginAccessControl'})is None,'Temporary origin access control remains')
    for kind,pid in policies:
        require(absent(a,'cloudfront','get-'+kind+'-policy-config',{'Id':pid},{'NoSuchCachePolicy','NoSuchOriginRequestPolicy'})is None,'Temporary CloudFront policy remains')
    if domain:require(absent(a,'apigatewayv2','get-domain-name',{'DomainName':c['hosting']['apiHostname']},{'NotFoundException'})is None,'Temporary API domain remains')
    sending=a.call('secretsmanager','describe-secret',{'SecretId':c['email']['apiKeySecretName']});require(not sending.get('DeletedDate'),'Reused sending secret was not retained')
    result={**module,'consumerResourcesDeleted':deleted,'consumerAbsenceVerified':True,'parentZoneRetained':True,'mailgunSecretRetained':True};save('cleanup.json',result);return result
def absent_region_certificate(a,arn,region):
    from .aws import AwsError
    try:a.call('acm','describe-certificate',{'CertificateArn':arn},region=region)
    except AwsError as error:
        if error.code=='ResourceNotFoundException':return True
        raise
    return False

def portal():
    """Build the same embedded engine/adapter used by Setup and publish the fixture."""
    c=configuration();a=Aws(c);a.guard();h=read('hosting.json');resources=read('resources.json');require(resources['sourceSha256']==verify_build()['sourceSha256'],'Portal source differs from deployed source')
    owned(a.call('s3api','get-bucket-tagging',{'Bucket':h['bucket']})['TagSet'],tags(c),'Temporary portal upload target')
    script=PRIVATE/'build-consumer-portal.mjs'
    script.write_text('''import{cpSync,readFileSync,writeFileSync,mkdirSync,rmSync}from'node:fs';import{join,resolve,dirname}from'node:path';import{spawnSync}from'node:child_process';import{integrateAuthenticationPortal}from'../../Setup/authentication.mjs';
const root=resolve('Authentication/.deployment/consumer-portal'),app=join(root,'app');rmSync(root,{recursive:true,force:true});cpSync('Portal/preview',app,{recursive:true,filter:path=>!path.split('/').some(part=>['node_modules','dist','evidence'].includes(part))});
const config=JSON.parse(readFileSync('Authentication/.deployment/acceptance/config.json'));const files=['src/main.jsx','src/App.jsx','src/UserPage.tsx'].map(path=>({path:'app/'+path,bytes:readFileSync(join(app,path))}));integrateAuthenticationPortal(files,(path,bytes)=>files.push({path,bytes:Buffer.from(bytes)}),config);
for(const file of files){const path=join(root,file.path);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,file.bytes)}
cpSync('Authentication/ui/src',join(app,'src/shared-authentication'),{recursive:true});cpSync('Authentication/ui/react-adapter.tsx',join(app,'src/AuthenticationGate.tsx'));cpSync('Authentication/ui/member-adapter.tsx',join(app,'src/authentication-users.tsx'));
for(const args of [['ci','--offline','--no-audit','--no-fund'],['run','build']]){const result=spawnSync('npm',args,{cwd:app,encoding:'utf8'});if(result.status!==0)throw new Error(result.stderr)}console.log(join(app,'dist/client'));
''')
    build=subprocess.run(['node',str(script)],cwd=ROOT.parent,capture_output=True,text=True);require(build.returncode==0,'Consumer portal build failed: '+build.stderr[-2000:]);output=Path(build.stdout.strip()).resolve();require(output.is_relative_to(PRIVATE),'Portal output escaped private build scope')
    upload=subprocess.run(['aws','s3','sync',str(output),'s3://'+h['bucket']+'/', '--profile',PROFILE,'--region',REGION,'--no-progress','--cache-control','no-store'],capture_output=True,text=True);require(upload.returncode==0,'Consumer portal upload failed: '+upload.stderr[-2000:])
    result={'passed':True,'sourceSha256':resources['sourceSha256'],'portalOrigins':[app['origins'][0]for app in c['applications']],'publicApiOrigin':c['hosting']['publicApiOrigin']};save('consumer-portal.json',result);return result
