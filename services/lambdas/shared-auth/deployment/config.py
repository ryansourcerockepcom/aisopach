"""Closed, non-secret project configuration for a portable Authentication install."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
import uuid
import unicodedata


class ConfigurationError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ConfigurationError(message)


def closed(value, fields, label):
    require(isinstance(value, dict) and set(value) == set(fields),
            f"{label} requires exactly {', '.join(sorted(fields))}")


def text(value, label, maximum=256):
    require(isinstance(value, str) and 0 < len(value) <= maximum
            and value == value.strip() and not any(ord(c) < 32 for c in value),
            f"Invalid {label}")
    return value


def matching(value, pattern, label):
    require(isinstance(value, str) and re.fullmatch(pattern, value) is not None,
            f"Invalid {label}")
    return value


def hostname(value, label):
    text(value, label, 253)
    matching(value, r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", label)
    require('.' in value and all(0 < len(part) <= 63 and not part.startswith('-')
            and not part.endswith('-') for part in value.split('.')), f"Invalid {label}")
    require(not re.fullmatch(r"[0-9.]+", value), f"{label} cannot be an IP address")
    return value


def directory_mapping(value):
    require(isinstance(value, dict), 'clientDirectory must be an object')
    defaults={'partitionKeyAttribute':'clientId','partitionKeyValueTemplate':'{id}',
              'sortKeyAttribute':None,'sortKeyValue':None,'displayNamePath':'businessName'}
    mapping={**defaults,**value}
    closed(mapping, ('tableName',*defaults), 'clientDirectory')
    matching(mapping['tableName'],r'[A-Za-z0-9][A-Za-z0-9_.-]{2,254}','clientDirectory.tableName')
    attr=lambda v: isinstance(v,str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_-]{0,254}',v) is not None
    require(attr(mapping['partitionKeyAttribute']),'Invalid clientDirectory.partitionKeyAttribute')
    template=text(mapping['partitionKeyValueTemplate'],'clientDirectory.partitionKeyValueTemplate',1024)
    require(len(template.encode())<=1024 and not any(unicodedata.category(c)=='Cc'for c in template),'Invalid directory partition template')
    require(template.count('{id}')==1 and not any(c in template.replace('{id}','')for c in '{}'),'Directory partition template must contain exactly one {id} and no other placeholders')
    key,fixed=mapping['sortKeyAttribute'],mapping['sortKeyValue']
    require((key is None and fixed is None) or (attr(key) and key!=mapping['partitionKeyAttribute'] and isinstance(fixed,str)), 'Directory sort key attribute and fixed value must be configured together and differ from the partition key')
    if fixed is not None:
        text(fixed,'clientDirectory.sortKeyValue',1024)
        require(len(fixed.encode())<=1024 and not any(unicodedata.category(c)=='Cc'for c in fixed),'Invalid directory sort key value')
    path=text(mapping['displayNamePath'],'clientDirectory.displayNamePath',1024)
    require(len(path.split('.'))<=32 and all(attr(p)for p in path.split('.')),'Invalid directory display-name dot path')
    return mapping


TOP_LEVEL = ('schemaVersion', 'exampleOnly', 'project', 'environment', 'ownerId',
             'aws', 'resources', 'branding', 'hosting', 'email', 'applications')
RESOURCE_FIELDS = ('userPool', 'authTable', 'exchangeCodeTable', 'apiFunction',
                   'triggerFunction', 'originFunction', 'api', 'rolePrefix',
                   'clientDirectory', 'auditTable', 'originSecretName', 'auditMetricNamespace')


def validate(value):
    value=deepcopy(value)
    closed(value, TOP_LEVEL, 'Authentication configuration')
    require(value['schemaVersion'] == 3 and type(value['schemaVersion']) is int, 'schemaVersion must be 3')
    require(type(value['exampleOnly']) is bool, 'exampleOnly must be boolean')
    for field in ('project', 'environment'):
        matching(value[field], r'[a-z][a-z0-9-]{0,39}', field)
    try:
        owner = uuid.UUID(value['ownerId'])
    except (ValueError, TypeError, AttributeError):
        raise ConfigurationError('ownerId must be a canonical UUIDv4') from None
    require(owner.version == 4 and str(owner) == value['ownerId'], 'ownerId must be a canonical UUIDv4')
    aws = value['aws']
    closed(aws, ('profile', 'accountId', 'region'), 'aws')
    matching(aws['profile'], r'[A-Za-z0-9_.-]{1,100}', 'aws.profile')
    matching(aws['accountId'], r'[0-9]{12}', 'aws.accountId')
    matching(aws['region'], r'(?:us|eu|ap|ca|sa|me|af|il|mx)-[a-z]+-[0-9]+', 'aws.region')
    resources = value['resources']
    require(isinstance(resources,dict),'resources must be an object')
    if 'clientTable' in resources:
        require('clientDirectory' not in resources,'Configure clientDirectory or legacy clientTable, never both')
        resources['clientDirectory']={'tableName':resources.pop('clientTable')}
    resources['clientDirectory']=directory_mapping(resources.get('clientDirectory'))
    closed(resources, RESOURCE_FIELDS, 'resources')
    for field in RESOURCE_FIELDS:
        if field=='clientDirectory':continue
        if field=='originSecretName':
            matching(resources[field],r'[A-Za-z0-9/_+=.@-]{1,512}',f'resources.{field}')
        elif field=='auditMetricNamespace':
            matching(resources[field],r'[A-Za-z0-9][A-Za-z0-9_./-]{0,254}',f'resources.{field}')
        else:
            limit=255 if field.endswith('Table') else 128 if field in ('userPool','api') else 64
            matching(resources[field],rf'[A-Za-z0-9][A-Za-z0-9_.-]{{2,{limit-1}}}',f'resources.{field}')
    require(resources['authTable'] != resources['exchangeCodeTable'], 'Auth and exchange tables must differ')
    require(len({resources[k] for k in ('apiFunction', 'triggerFunction', 'originFunction')}) == 3,
            'Lambda function names must differ')
    require(len(resources['rolePrefix']) + len('-origin-authorizer') <= 64, 'rolePrefix is too long for execution roles')
    require(all(len(resources[k]) <= 64 for k in ('apiFunction', 'triggerFunction', 'originFunction', 'rolePrefix')),
            'Lambda/role names exceed their AWS limits')
    require(len({resources[k] for k in ('authTable','exchangeCodeTable','auditTable')}|{resources['clientDirectory']['tableName']}) == 4,
            'Auth tables must be separate from consuming-application business and audit tables')
    closed(value['branding'], ('name',), 'branding')
    text(value['branding']['name'], 'branding.name', 100)
    hosting = value['hosting']
    closed(hosting, ('apiHostname', 'hostedZoneId', 'cloudFrontDistributionIds','publicApiOrigin'), 'hosting')
    hostname(hosting['apiHostname'], 'hosting.apiHostname')
    public=urlsplit(hosting['publicApiOrigin'])
    require(public.scheme=='https' and public.hostname and not public.path and not public.query and not public.fragment and not public.username and not public.password and public.port in (None,443),'publicApiOrigin must be an exact HTTPS origin')

    matching(hosting['hostedZoneId'], r'[A-Z0-9_]{1,64}', 'hosting.hostedZoneId')
    require(isinstance(hosting['cloudFrontDistributionIds'],list) and hosting['cloudFrontDistributionIds'], 'At least one consuming distribution is required')
    for distribution in hosting['cloudFrontDistributionIds']:
        matching(distribution,r'[A-Z0-9_]{1,64}','hosting distribution')
    email = value['email']
    require(isinstance(email, dict), 'email must be an object')
    provider = email.get('provider')
    if provider == 'ses':
        closed(email, ('provider',), 'SES email')
    elif provider == 'mailgun':
        closed(email, ('provider', 'apiKeySecretName', 'apiRegion'), 'Mailgun email')
        matching(email['apiKeySecretName'], r'[A-Za-z0-9/_+=.@-]{1,200}', 'email.apiKeySecretName')
        require(email['apiRegion'] in ('us', 'eu'), 'Mailgun apiRegion must be us or eu')
    else:
        raise ConfigurationError('email.provider must be ses or mailgun; no fallback provider')
    apps = value['applications']
    require(isinstance(apps, list) and 1 <= len(apps) <= 20, 'Configure one or more applications')
    ids, clients = set(), {}
    from .permissions import APP_ACTIONS, CLIENT_ACTIONS
    for app in apps:
        require(isinstance(app,dict),'application must be an object')
        app.setdefault('managedClientApplications',[])
        app.setdefault('clientDirectoryConditions',[])
        closed(app, ('id', 'name', 'clientName', 'vendor', 'rpId', 'origins', 'callbackUrls',
                     'policyStoreId', 'roles', 'clientRoles', 'appRolePermissions', 'clientRolePermissions','senderIdentity','loginBranding','managedClientApplications','clientDirectoryConditions'), 'application')
        matching(app['id'], r'[a-z][a-z0-9-]{0,39}', 'application.id')
        text(app['name'], 'application.name', 100)
        text(app['clientName'], 'application.clientName', 100)
        text(app['vendor'], 'application.vendor', 100)
        hostname(app['rpId'], 'application.rpId')
        matching(app['senderIdentity'],r'[^<>\s@"\\]+@[^<>\s@"\\]+','application.senderIdentity')
        hostname(app['senderIdentity'].rsplit('@',1)[1],'brand sender domain')
        brand=app['loginBranding'];closed(brand,('displayName','logoUrl','badgeLight','badgeDark','primaryColor','termsUrl'),'loginBranding')
        text(brand['displayName'],'brand displayName',100);matching(brand['primaryColor'],r'#[0-9A-Fa-f]{6}','brand primaryColor')
        for field in ('logoUrl','badgeLight','badgeDark','termsUrl'):
            url=brand[field]
            require(url is None or (isinstance(url,str) and ((url.startswith('/') and not url.startswith('//') and '\\' not in url) or (urlsplit(url).scheme=='https' and urlsplit(url).hostname and not urlsplit(url).username and not urlsplit(url).password))), 'Invalid brand asset URL')

        require(app['id'] not in ids,'Application IDs must be unique')
        ids.add(app['id'])
        context={key:app[key] for key in ('vendor','rpId','origins','callbackUrls','senderIdentity','loginBranding')}
        require(app['clientName'] not in clients or clients[app['clientName']]==context,'Applications sharing a Cognito app client must share the same brand and portal binding')
        for other_name,other in clients.items():
            if other_name!=app['clientName']:
                require(other['vendor']!=app['vendor'],'Different Cognito clients must have distinct brand vendors')
                require(other['rpId']!=app['rpId'] and not other['rpId'].endswith('.'+app['rpId']) and not app['rpId'].endswith('.'+other['rpId']),'Different Cognito clients must have distinct brand RP/apex domains without overlap')
                require(other['senderIdentity'].lower()!=app['senderIdentity'].lower(),'Different Cognito clients must have distinct brand sender identities')
        clients[app['clientName']]=context
        require(isinstance(app['policyStoreId'], str) and (not app['policyStoreId'] or
                re.fullmatch(r'[A-Za-z0-9-]{1,100}', app['policyStoreId'])), 'Invalid policyStoreId')
        origins = app['origins']
        require(isinstance(origins, list) and 1 <= len(origins) <= 20 and all(isinstance(o,str) for o in origins)
                and len(set(origins)) == len(origins), 'Application origins must be unique HTTPS origins')
        for origin in origins:
            u = urlsplit(origin)
            require(u.scheme == 'https' and u.hostname and not u.username and not u.password
                    and not u.query and not u.fragment and not u.path and u.port in (None,443), 'Exact HTTPS origin required')
            require(u.hostname == app['rpId'] or u.hostname.endswith('.' + app['rpId']), 'Origin must be inside the WebAuthn RP')
        callbacks = app['callbackUrls']
        require(isinstance(callbacks, list) and callbacks and all(isinstance(c,str) for c in callbacks), 'callbackUrls required')
        for callback in callbacks:
            u = urlsplit(callback)
            require(u.scheme == 'https' and f'{u.scheme}://{u.netloc}' in origins
                    and not u.username and not u.password and not u.fragment, 'Callback must use a configured application origin')
        for field in ('roles', 'clientRoles'):
            roles = app[field]
            require(isinstance(roles,list) and len(roles)<=50 and all(isinstance(r,str) for r in roles)
                    and len(set(roles))==len(roles), 'Role catalogs must be unique strings')
            for role in roles: matching(role,r'[A-Za-z][A-Za-z0-9_-]{0,63}','role')
        for field, roles, allowed in (('appRolePermissions',app['roles'],APP_ACTIONS),
                                      ('clientRolePermissions',app['clientRoles'],CLIENT_ACTIONS)):
            mapping=app[field]
            require(isinstance(mapping,dict) and set(mapping)==set(roles), 'Every role needs an explicit permission map')
            for actions in mapping.values():
                require(isinstance(actions,list) and all(a in allowed for a in actions)
                        and len(set(actions))==len(actions), 'Role map contains duplicate or out-of-scope actions')
    validate_client_management(apps)
    return deepcopy(value)


def validate_client_management(apps):
    by_id={app['id']:app for app in apps}
    for app in apps:
        targets=app['managedClientApplications'];conditions=app['clientDirectoryConditions']
        require(isinstance(targets,list) and len(targets)<=20 and all(isinstance(t,str)for t in targets) and len(set(targets))==len(targets),'Invalid managedClientApplications')
        require(isinstance(conditions,list) and len(conditions)<=32,'Invalid clientDirectoryConditions')
        paths=set()
        for condition in conditions:
            closed(condition,('path','equals'),'directory condition')
            path=text(condition['path'],'directory condition path',1024)
            require(len(path.split('.'))<=32 and all(re.fullmatch(r'[A-Za-z_][A-Za-z0-9_-]{0,254}',p)for p in path.split('.')) and path not in paths,'Invalid or duplicate directory condition path')
            paths.add(path);scalar=condition['equals']
            require(type(scalar) is bool or isinstance(scalar,str),'Directory equality must be a string or boolean')
            if isinstance(scalar,str):text(scalar,'directory equality',256)
        for target_id in targets:
            require(target_id in by_id,'Unknown managed client application')
            target=by_id[target_id]
            require(all(app[k]==target[k]for k in ('clientName','vendor','rpId','origins')) and target['clientDirectoryConditions'],'Managed applications must share one brand/client and have checked directory conditions')
    scoped=[app for app in apps if app['clientDirectoryConditions']]
    for i,left in enumerate(scoped):
        for right in scoped[i+1:]:
            if left['vendor']!=right['vendor']:continue
            require(any(a['path']==b['path'] and (type(a['equals']) is not type(b['equals']) or a['equals']!=b['equals']) for a in left['clientDirectoryConditions']for b in right['clientDirectoryConditions']),'Client application directory conditions must be mutually exclusive within a vendor; CLIENT# roles cannot be independent by application')


def load(path):
    return validate(json.loads(Path(path).read_text()))


def tags(config):
    return {'shared-tools:component':'Authentication','shared-tools:project':config['project'],
            'shared-tools:environment':config['environment'],'shared-tools:owner':config['ownerId']}


def table_plans(config):
    account,region=config['aws']['accountId'],config['aws']['region']
    result={}
    for logical,field,keys in (('auth','authTable',[('pk','HASH'),('sk','RANGE')]),
                               ('exchangeCodes','exchangeCodeTable',[('code','HASH')])):
        name=config['resources'][field]
        create={'TableName':name,'KeySchema':[{'AttributeName':k,'KeyType':t}for k,t in keys],
                'AttributeDefinitions':[{'AttributeName':k,'AttributeType':'S'}for k,_ in keys],
                'BillingMode':'PAY_PER_REQUEST','DeletionProtectionEnabled':True,
                'Tags':[{'Key':k,'Value':v}for k,v in tags(config).items()]}
        if logical=='auth':
            create['AttributeDefinitions'] += [{'AttributeName':'credentialId','AttributeType':'S'},
                                               {'AttributeName':'email','AttributeType':'S'}]
            create['GlobalSecondaryIndexes']=[
                {'IndexName':'credentialId-index','KeySchema':[{'AttributeName':'credentialId','KeyType':'HASH'}],
                 'Projection':{'ProjectionType':'ALL'}},
                {'IndexName':'email-index','KeySchema':[{'AttributeName':'email','KeyType':'HASH'},
                                                     {'AttributeName':'sk','KeyType':'RANGE'}],
                 'Projection':{'ProjectionType':'ALL'}}]
        result[logical]={'create':create,'arn':f'arn:aws:dynamodb:{region}:{account}:table/{name}',
                         'pointInTimeRecovery':{'PointInTimeRecoveryEnabled':True,'RecoveryPeriodInDays':35},'ttlAttribute':'ttl'}
    result['auth']['create']['StreamSpecification']={'StreamEnabled':True,'StreamViewType':'NEW_AND_OLD_IMAGES'}
    result['auth']['auditProcessor']={'idField':'pk','nameFields':['email'],'clientIdField':'clientId','skipSkPrefixes':['SELECTION#']}
    return result


def client_plan(config,app):
    # Workspace configure-app-clients.sh: Auth clients use 30-minute access/ID
    # tokens, a five-day refresh lifetime and a three-minute custom-auth session.
    return {'ClientName':app['clientName'],'GenerateSecret':False,
            'ExplicitAuthFlows':['ALLOW_CUSTOM_AUTH','ALLOW_REFRESH_TOKEN_AUTH'],
            'PreventUserExistenceErrors':'ENABLED','EnableTokenRevocation':True,
            'AuthSessionValidity':10,'AccessTokenValidity':30,'IdTokenValidity':30,'RefreshTokenValidity':5,
            'TokenValidityUnits':{'AccessToken':'minutes','IdToken':'minutes','RefreshToken':'days'},
            'ReadAttributes':['email','email_verified'],'WriteAttributes':[],'AllowedOAuthFlowsUserPoolClient':False}


def client_matches(actual,desired):
    # Cognito omits empty WriteAttributes in DescribeUserPoolClient. This is the
    # service representation of the submitted empty override, not deny-all access;
    # V2 scope suppression is the actual self-service mutation boundary.
    for key,expected in desired.items():
        if key=='GenerateSecret':continue
        observed=actual.get(key)
        if isinstance(expected,list):
            if sorted(observed or [])!=sorted(expected):return False
        elif observed!=expected:return False
    return True


def build_plan(config):
    config=validate(config);n=config['resources'];region=config['aws']['region'];account=config['aws']['accountId']
    from .permissions import store_plans
    trigger=f'arn:aws:lambda:{region}:{account}:function:{n["triggerFunction"]}'
    return {'schemaVersion':3,'component':'Authentication','config':config,'ownershipTags':tags(config),
        'cognito':{'pool':{'PoolName':n['userPool'],'DeletionProtection':'ACTIVE','UserPoolTier':'ESSENTIALS',
            'AdminCreateUserConfig':{'AllowAdminCreateUserOnly':True},'UsernameConfiguration':{'CaseSensitive':True},
            'AliasAttributes':['email'],'Schema':[{'Name':'email','AttributeDataType':'String','Mutable':True,'Required':False}],
            'MfaConfiguration':'OFF','UserPoolTags':tags(config)},
            'client':client_plan(config,config['applications'][0]),
            'clients':{a['id']:client_plan(config,a)for a in config['applications']},
            'triggers':{'DefineAuthChallenge':trigger,'CreateAuthChallenge':trigger,'VerifyAuthChallengeResponse':trigger,
                'PostAuthentication':trigger,'PreTokenGenerationConfig':{'LambdaArn':trigger,'LambdaVersion':'V2_0'}},
            'identityInvariant':'Opaque UUID username/sub with verified changeable email alias and PROFILE contact copy',
            'tokenBoundary':{'authenticator':'Amazon Cognito','tokenIssuer':'Amazon Cognito',
                'suppressedAccessTokenScopes':['aws.cognito.signin.user.admin']}},
        'tables':table_plans(config),'permissionStores':store_plans(config),
        'lambdas':[{'name':n[field],'artifact':binary+'.zip','binary':binary,'runtime':'provided.al2023','architecture':'arm64'}
            for field,binary in [('apiFunction','auth-api'),('triggerFunction','auth-triggers'),('originFunction','origin-authorizer')]],
        'email':config['email'],'hosting':{'mode':'embedded','distributionIds':config['hosting']['cloudFrontDistributionIds'],
            'apiHostname':config['hosting']['apiHostname'],'path':'/auth/*','cache':'disabled'},
        'storageResponsibilities':{'auth':['profiles','application grants','client memberships','passkey credentials',
            'WebAuthn challenges','email changes','login selection'],'exchangeCodes':['one-use existing Cognito token handoffs']},
        'exchangeCodeContract':{'table':'exchangeCodes','key':'code','ttlAttribute':'ttl','lifetimeSeconds':60,
            'consume':'conditional delete with ALL_OLD','tokens':'existing Cognito tokens; no alternative token issuer'}}
