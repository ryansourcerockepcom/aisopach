"""Idempotent primitives for the Authentication-owned identity foundation.

These are called by the complete release deployer after all runtime preflights.
They never migrate users, replace incompatible pools/tables, or take over a name.
"""
from __future__ import annotations

from copy import deepcopy
import time
from .aws import AwsError, absent, owned
from .config import build_plan, require, tags


POOL_MUTABLE_FIELDS = (
    'Policies', 'LambdaConfig', 'AutoVerifiedAttributes', 'SmsVerificationMessage',
    'EmailVerificationMessage', 'EmailVerificationSubject', 'VerificationMessageTemplate',
    'SmsAuthenticationMessage', 'MfaConfiguration', 'DeviceConfiguration',
    'EmailConfiguration', 'SmsConfiguration', 'UserPoolTags', 'AdminCreateUserConfig',
    'UserPoolAddOns', 'AccountRecoverySetting', 'UserAttributeUpdateSettings',
    'DeletionProtection', 'UserPoolTier',
)


def pool_update(actual, pool_id, **changes):
    """Cognito resets omitted settings; retain unrelated mutable pool settings."""
    update = {key: deepcopy(actual[key]) for key in POOL_MUTABLE_FIELDS if key in actual}
    return {**update, 'UserPoolId': pool_id, **changes}


class Foundation:
    def __init__(self, config, aws, *, plan=None):
        self.config, self.aws = config, aws
        # An explicit component plan also supports an IAM-invoked acceptance
        # fixture without fabricating consumer DNS/CloudFront resource inputs.
        self.plan = build_plan(config) if plan is None else plan
        self.tags = tags(config)

    def tables(self):
        """Reconcile both required source tables; never silently omit exchange codes."""
        self.aws.guard()
        return {logical: self._table(logical) for logical in self.plan['tables']}

    def _table(self, logical):
        specification = self.plan['tables'][logical]
        desired = specification['create']
        name = desired['TableName']
        result = absent(self.aws, 'dynamodb', 'describe-table', {'TableName': name},
                        {'ResourceNotFoundException'})
        if result is None:
            self.aws.call('dynamodb', 'create-table', desired)
            # Waiting is explicit and bounded by the transport. Subsequent resource
            # stages are not attempted until the physical table is available.
            self.aws.call('dynamodb', 'wait', {'TableName': name}, waiter='table-exists')
            result = self.aws.call('dynamodb', 'describe-table', {'TableName': name})
        actual = result['Table']
        require(actual.get('TableStatus') == 'ACTIVE', f'{name} is not ACTIVE; rerun after convergence')
        arn = actual['TableArn']
        require(arn == specification['arn'], 'Table ARN differs from the configured account/region/name')
        owned(self.aws.call('dynamodb', 'list-tags-of-resource', {'ResourceArn': arn}).get('Tags'),
              self.tags, name)
        normalize = lambda fields: sorted(fields, key=lambda field: field['AttributeName'])
        require(normalize(actual['KeySchema']) == normalize(desired['KeySchema']),
                f'Existing {logical} table has incompatible primary keys; refusing replacement')
        require(normalize(actual['AttributeDefinitions']) == normalize(desired['AttributeDefinitions']),
                f'Existing {logical} table has an incompatible attribute/index contract')
        def indexes(value):
            return sorted([{'IndexName': item['IndexName'], 'KeySchema': normalize(item['KeySchema']),
                            'Projection': item['Projection']} for item in value], key=lambda item: item['IndexName'])
        require(indexes(actual.get('GlobalSecondaryIndexes', []))
                == indexes(desired.get('GlobalSecondaryIndexes', []))
                and not actual.get('LocalSecondaryIndexes'),
                f'Unexpected {logical} table indexes require explicit contract reconciliation')
        update = {'TableName': name}
        if not actual.get('DeletionProtectionEnabled'):
            update['DeletionProtectionEnabled'] = True
        if actual.get('BillingModeSummary', {}).get('BillingMode') != 'PAY_PER_REQUEST':
            update['BillingMode'] = 'PAY_PER_REQUEST'
        if len(update) > 1:
            self.aws.call('dynamodb', 'update-table', update)
            self.aws.call('dynamodb', 'wait', {'TableName': name}, waiter='table-exists')
            actual = self.aws.call('dynamodb', 'describe-table', {'TableName': name})['Table']
        require(actual.get('DeletionProtectionEnabled') is True,
                f'Deletion protection is not enabled on {name}')
        backups = self.aws.call('dynamodb', 'describe-continuous-backups', {'TableName': name})
        backup = backups['ContinuousBackupsDescription'].get('PointInTimeRecoveryDescription', {})
        if (backup.get('PointInTimeRecoveryStatus') != 'ENABLED'
                or backup.get('RecoveryPeriodInDays') != 35):
            # A newly ACTIVE table can briefly reject PITR activation while the
            # continuous-backup service catches up. Retry only that service code.
            for attempt in range(10):
                try:
                    self.aws.call('dynamodb', 'update-continuous-backups', {
                        'TableName': name, 'PointInTimeRecoverySpecification': specification['pointInTimeRecovery']})
                    break
                except AwsError as error:
                    if error.code != 'ContinuousBackupsUnavailableException' or attempt == 9:
                        raise
                    time.sleep(3)
            backup = self.aws.call('dynamodb', 'describe-continuous-backups', {'TableName': name})[
                'ContinuousBackupsDescription'].get('PointInTimeRecoveryDescription', {})
        require(backup.get('PointInTimeRecoveryStatus') == 'ENABLED'
                and backup.get('RecoveryPeriodInDays') == 35,
                f'PITR readback is not enabled for 35 days on {name}; no completed deployment is claimed')
        ttl = self.aws.call('dynamodb', 'describe-time-to-live', {'TableName': name})['TimeToLiveDescription']
        status = ttl.get('TimeToLiveStatus')
        if status in ('ENABLED', 'ENABLING'):
            require(ttl.get('AttributeName') == specification['ttlAttribute'],
                    f'Unexpected TTL attribute on {name}')
        else:
            require(status == 'DISABLED', 'TTL is still converging; rerun after completion')
            self.aws.call('dynamodb', 'update-time-to-live', {
                'TableName': name, 'TimeToLiveSpecification': {
                    'Enabled': True, 'AttributeName': specification['ttlAttribute']}})
        if 'StreamSpecification' in desired:
            if actual.get('StreamSpecification') != desired['StreamSpecification']:
                self.aws.call('dynamodb','update-table',{'TableName':name,'StreamSpecification':desired['StreamSpecification']})
                self.aws.call('dynamodb','wait',{'TableName':name},waiter='table-exists')
                actual=self.aws.call('dynamodb','describe-table',{'TableName':name})['Table']
            require(actual.get('StreamSpecification') == desired['StreamSpecification'] and actual.get('LatestStreamArn'), 'Auth audit stream readback differs')
        return {'tableName': name, 'tableArn': arn, **({'streamArn':actual['LatestStreamArn'],'auditProcessor':specification['auditProcessor']} if 'StreamSpecification' in desired else {})}

    def secret(self, name):
        """Create an owned empty secret reference. Values are handled by the caller."""
        actual = absent(self.aws, 'secretsmanager', 'describe-secret', {'SecretId': name},
                        {'ResourceNotFoundException'})
        if actual is None:
            self.aws.call('secretsmanager', 'create-secret', {
                'Name': name, 'Description': f'Authentication runtime credential for {self.config["project"]}',
                'Tags': [{'Key': key, 'Value': value} for key, value in self.tags.items()]})
            actual = self.aws.call('secretsmanager', 'describe-secret', {'SecretId': name})
        owned(actual.get('Tags'), self.tags, name)
        require('DeletedDate' not in actual, f'Runtime secret is scheduled for deletion: {name}')
        return {'name': name, 'arn': actual['ARN'],
                'configured': any('AWSCURRENT' in stages
                                  for stages in actual.get('VersionIdsToStages', {}).values())}

    def pool(self,expected_pool_id=None):
        desired = deepcopy(self.plan['cognito']['pool'])
        matches, token = [], None
        while True:
            payload = {'MaxResults': 60, **({'NextToken': token} if token else {})}
            result = self.aws.call('cognito-idp', 'list-user-pools', payload)
            matches += [pool for pool in result.get('UserPools', []) if pool['Name'] == desired['PoolName']]
            token = result.get('NextToken')
            if not token:
                break
        require(len(matches) <= 1, 'More than one pool has this name; refusing ambiguous adoption')
        if not matches:
            require(expected_pool_id is None,'Approved candidate pool disappeared; refusing to create a replacement')
            result = self.aws.call('cognito-idp', 'create-user-pool', desired)
            pool_id = result['UserPool']['Id']
        else:
            pool_id = matches[0]['Id']
            require(expected_pool_id in (None,pool_id),'Candidate pool changed before reconciliation')
        actual = self.aws.call('cognito-idp', 'describe-user-pool', {'UserPoolId': pool_id})['UserPool']
        owned(actual.get('UserPoolTags'), self.tags, desired['PoolName'])
        require(not actual.get('UsernameAttributes') and actual.get('AliasAttributes') == ['email']
                and not actual.get('AutoVerifiedAttributes'),
                'Existing pool lacks the email alias contract; refusing implicit identity migration')
        require(actual.get('UsernameConfiguration', {}).get('CaseSensitive') is True,
                'Pool username configuration differs; refusing implicit identity migration')
        require(all(not row.get('Name', '').startswith('custom:')
                    and (not row.get('Required') or row.get('Name') == 'sub')
                    for row in actual.get('SchemaAttributes', [])),
                'Existing pool requires profile/custom attributes; refusing replacement')
        require(any(row.get('Name') == 'email' and row.get('Mutable') is True for row in actual.get('SchemaAttributes', [])), 'Pool email must be changeable')
        require(actual.get('AdminCreateUserConfig', {}).get('AllowAdminCreateUserOnly') is True,
                'Authentication requires controlled UUID provisioning; public Cognito signup is not allowed')
        require(actual.get('UserPoolTier', 'LITE') in ('LITE', 'ESSENTIALS'),
                'Refusing to downgrade a pool from an unselected feature plan')
        if actual.get('DeletionProtection') != 'ACTIVE' or actual.get('UserPoolTier') != 'ESSENTIALS':
            update = pool_update(actual, pool_id, DeletionProtection='ACTIVE', UserPoolTier='ESSENTIALS')
            self.aws.call('cognito-idp', 'update-user-pool', update)
            actual = self.aws.call('cognito-idp', 'describe-user-pool', {'UserPoolId': pool_id})['UserPool']
        require(actual.get('UserPoolTier') == 'ESSENTIALS' and actual.get('DeletionProtection') == 'ACTIVE',
                'Cognito feature plan/deletion protection readback differs')
        return {'poolId': pool_id, 'poolArn': actual['Arn']}

    def bind_pre_token(self, pool_id):
        """Bind the owned Rust trigger only after Lambda publication and permission setup."""
        desired = self.plan['cognito']['triggers']['PreTokenGenerationConfig']
        function = self.aws.call('lambda', 'get-function', {'FunctionName': desired['LambdaArn']})
        owned(function.get('Tags'), self.tags, desired['LambdaArn'])
        definition = function['Configuration']
        require(definition.get('FunctionArn') == desired['LambdaArn']
                and definition.get('Runtime') == 'provided.al2023'
                and definition.get('Architectures') == ['arm64'],
                'Pre-token binding requires the owned native Rust Lambda artifact')
        actual = self.aws.call('cognito-idp', 'describe-user-pool', {'UserPoolId': pool_id})['UserPool']
        owned(actual.get('UserPoolTags'), self.tags, pool_id)
        require(actual.get('Name') == self.config['resources']['userPool']
                and actual.get('UserPoolTier') == 'ESSENTIALS',
                'Pre-token binding requires the configured Essentials pool')
        existing = deepcopy(actual.get('LambdaConfig', {}))
        for previous in (existing.get('PreTokenGeneration'),
                         existing.get('PreTokenGenerationConfig', {}).get('LambdaArn')):
            require(previous in (None, desired['LambdaArn']),
                    'Refusing to replace an unrelated pre-token Lambda binding')
        if existing.get('PreTokenGenerationConfig') != desired:
            existing['PreTokenGenerationConfig'] = desired
            self.aws.call('cognito-idp', 'update-user-pool', pool_update(actual, pool_id, LambdaConfig=existing))
        actual = self.aws.call('cognito-idp', 'describe-user-pool', {'UserPoolId': pool_id})['UserPool']
        require(actual.get('LambdaConfig', {}).get('PreTokenGenerationConfig') == desired,
                'Cognito V2 pre-token binding readback differs')
        return deepcopy(desired)
