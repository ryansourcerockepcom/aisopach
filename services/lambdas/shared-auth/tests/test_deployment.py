"""Deployment tests use synthetic AWS responses; no credentials or cloud calls."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from deployment.aws import Aws, AwsError
from deployment.config import ConfigurationError, build_plan, tags, validate
from deployment.foundation import Foundation


def config():
    return json.loads((ROOT / 'project.example.json').read_text())


class TableAws:
    guard = Aws.guard

    def __init__(self, settings):
        self.config = settings
        self.tables, self.backups, self.ttls = {}, {}, {}
        self.calls, self.writes = [], []
        self.ignore_pitr_for = None

    def call(self, service, operation, payload=None, **options):
        self.calls.append((service, operation, deepcopy(payload)))
        if service == 'sts':
            return {'Account': self.config['aws']['accountId'],
                    'Arn': f'arn:aws:iam::{self.config["aws"]["accountId"]}:role/synthetic'}
        name = payload.get('TableName')
        if operation == 'describe-table':
            if name not in self.tables:
                raise AwsError(service, operation, 'ResourceNotFoundException')
            return {'Table': deepcopy(self.tables[name])}
        if operation == 'create-table':
            self.writes.append((operation, name))
            self.tables[name] = {**deepcopy(payload), 'TableStatus': 'ACTIVE',
                'TableArn': f'arn:aws:dynamodb:{self.config["aws"]["region"]}:{self.config["aws"]["accountId"]}:table/{name}',
                'BillingModeSummary': {'BillingMode': payload['BillingMode']}, **({'LatestStreamArn':'arn:synthetic:stream/'+name} if payload.get('StreamSpecification') else {})}
            return {}
        if operation == 'update-table':
            self.writes.append((operation, name))
            self.tables[name].update(deepcopy(payload))
            if 'BillingMode' in payload:
                self.tables[name]['BillingModeSummary'] = {'BillingMode': payload['BillingMode']}
            return {}
        if operation == 'wait':
            assert options == {'waiter': 'table-exists'}
            return {}
        if operation == 'list-tags-of-resource':
            name = payload['ResourceArn'].split('/')[-1]
            return {'Tags': self.tables[name]['Tags']}
        if operation == 'describe-continuous-backups':
            days = self.backups.get(name)
            return {'ContinuousBackupsDescription': {'PointInTimeRecoveryDescription': {
                'PointInTimeRecoveryStatus': 'ENABLED' if days else 'DISABLED',
                **({'RecoveryPeriodInDays': days} if days else {})}}}
        if operation == 'update-continuous-backups':
            self.writes.append((operation, name))
            if name != self.ignore_pitr_for:
                self.backups[name] = payload['PointInTimeRecoverySpecification']['RecoveryPeriodInDays']
            return {}
        if operation == 'describe-time-to-live':
            attribute = self.ttls.get(name)
            return {'TimeToLiveDescription': {'TimeToLiveStatus': 'ENABLED' if attribute else 'DISABLED',
                                             **({'AttributeName': attribute} if attribute else {})}}
        if operation == 'update-time-to-live':
            self.writes.append((operation, name))
            self.ttls[name] = payload['TimeToLiveSpecification']['AttributeName']
            return {}
        raise AssertionError(f'Unexpected AWS operation {service}:{operation}')


class DeploymentTests(unittest.TestCase):
    def test_pool_requires_mutable_email_alias_and_client_reads_verified_email(self):
        settings = config()
        settings['resources']['userPool'] = 'another-project-auth'
        settings['resources']['authTable'] = 'Another-Auth-UserProfiles'
        before = deepcopy(settings)
        plan = build_plan(settings)
        self.assertEqual(settings, before)
        self.assertEqual(plan['cognito']['pool']['PoolName'], 'another-project-auth')
        self.assertEqual(plan['tables']['auth']['create']['TableName'], 'Another-Auth-UserProfiles')
        self.assertEqual(plan['tables']['exchangeCodes']['create']['KeySchema'],
                         [{'AttributeName': 'code', 'KeyType': 'HASH'}])
        self.assertTrue(all(table['create']['DeletionProtectionEnabled'] for table in plan['tables'].values()))
        self.assertNotIn('UsernameAttributes', plan['cognito']['pool'])
        self.assertNotIn('AutoVerifiedAttributes', plan['cognito']['pool'])
        self.assertEqual(plan['cognito']['pool']['Schema'], [{'Name':'email','AttributeDataType':'String','Mutable':True,'Required':False}])
        self.assertEqual(plan['cognito']['client']['ReadAttributes'], ['email','email_verified'])
        self.assertTrue(plan['cognito']['pool']['AdminCreateUserConfig']['AllowAdminCreateUserOnly'])

    def test_configuration_rejects_hidden_overrides_and_incompatible_rp_origins(self):
        for mutate in (
            lambda c: c.update(cognito={'UsernameAttributes': ['email']}),
            lambda c: c['resources'].pop('exchangeCodeTable'),
            lambda c: c['resources'].update(exchangeCodeTable=c['resources']['authTable']),
            lambda c: c['applications'][0].update(origins=['https://attacker.example.net']),
            lambda c: c['applications'][0].update(origins=['https://auth.example.com/']),
            lambda c: c['email'].update(provider='ses'),
            lambda c: c['applications'].append(deepcopy(c['applications'][0])),
        ):
            settings = config()
            mutate(settings)
            with self.subTest(settings=settings), self.assertRaises(ConfigurationError):
                validate(settings)

    def test_both_source_tables_keep_pitr_protection_and_data_across_reruns(self):
        settings = config()
        aws = TableAws(settings)
        deployer = Foundation(settings, aws)
        first = deployer.tables()
        self.assertEqual(set(first), {'auth', 'exchangeCodes'})
        self.assertTrue(first['auth']['streamArn'])
        self.assertEqual(first['auth']['auditProcessor'], {'idField':'pk','nameFields':['email'],'clientIdField':'clientId','skipSkPrefixes':['SELECTION#']})
        self.assertEqual(aws.tables[settings['resources']['authTable']]['StreamSpecification'], {'StreamEnabled':True,'StreamViewType':'NEW_AND_OLD_IMAGES'})
        for table in aws.tables.values():
            table['syntheticUserData'] = {'existing': 'preserved'}
        writes = list(aws.writes)
        second = deployer.tables()
        self.assertEqual(first, second)
        self.assertEqual(aws.writes, writes)
        for name, table in aws.tables.items():
            self.assertEqual(table['syntheticUserData'], {'existing': 'preserved'})
            self.assertTrue(table['DeletionProtectionEnabled'])
            self.assertEqual(aws.backups[name], 35)
        self.assertEqual(aws.ttls[settings['resources']['authTable']], 'ttl')
        self.assertEqual(aws.ttls[settings['resources']['exchangeCodeTable']], 'ttl')

    def test_named_foreign_table_collision_is_rejected_before_writes(self):
        settings = config()
        aws = TableAws(settings)
        deployer = Foundation(settings, aws)
        deployer.tables()
        aws.tables[settings['resources']['exchangeCodeTable']]['Tags'] = [{'Key': key, 'Value': value} for key, value in {
            **tags(settings), 'shared-tools:owner': 'someone-else'}.items()]
        writes = list(aws.writes)
        with self.assertRaises(ConfigurationError):
            deployer.tables()
        self.assertEqual(aws.writes, writes)

    def test_permission_failure_never_becomes_resource_absence_and_creation(self):
        class Denied:
            def guard(self):
                return None
            def call(self, service, operation, payload):
                raise AwsError(service, operation, 'AccessDeniedException')
        with self.assertRaises(AwsError) as failure:
            Foundation(config(), Denied()).tables()
        self.assertEqual(failure.exception.code, 'AccessDeniedException')

    def test_disabled_protections_are_reenabled_on_each_existing_table(self):
        settings = config()
        aws = TableAws(settings)
        deployer = Foundation(settings, aws)
        deployer.tables()
        for name, table in aws.tables.items():
            table['DeletionProtectionEnabled'] = False
            aws.backups[name] = None
        deployer.tables()
        for name, table in aws.tables.items():
            self.assertTrue(table['DeletionProtectionEnabled'])
            self.assertEqual(aws.backups[name], 35)

    def test_unenabled_exchange_table_pitr_is_not_reported_as_success(self):
        settings = config()
        aws = TableAws(settings)
        aws.ignore_pitr_for = settings['resources']['exchangeCodeTable']
        with self.assertRaises(ConfigurationError):
            Foundation(settings, aws).tables()
        self.assertNotIn(aws.ignore_pitr_for, aws.backups)

    def test_existing_email_required_pool_is_not_repurposed(self):
        settings = config()
        calls = []
        class EmailPool:
            def call(self, service, operation, payload):
                calls.append(operation)
                if operation == 'list-user-pools':
                    return {'UserPools': [{'Name': settings['resources']['userPool'], 'Id': 'us-east-2_example'}]}
                if operation == 'describe-user-pool':
                    return {'UserPool': {'UserPoolTags': tags(settings),
                                        'UsernameAttributes': ['email']}}
                raise AssertionError('No mutation is allowed for an incompatible existing pool')
        with self.assertRaises(ConfigurationError):
            Foundation(settings, EmailPool()).pool()
        self.assertEqual(calls, ['list-user-pools', 'describe-user-pool'])


if __name__ == '__main__':
    unittest.main()

class ContinuousBackupReadinessTests(unittest.TestCase):
    def test_new_active_table_retries_only_continuous_backup_readiness_and_still_requires_pitr(self):
        from unittest.mock import patch
        class Warming(TableAws):
            def __init__(self,c):super().__init__(c);self.not_ready=True
            def call(self,service,operation,payload=None,**options):
                if operation=='update-continuous-backups' and self.not_ready:
                    self.not_ready=False;raise AwsError(service,operation,'ContinuousBackupsUnavailableException')
                return super().call(service,operation,payload,**options)
        settings=config();aws=Warming(settings)
        with patch('deployment.foundation.time.sleep')as sleep:Foundation(settings,aws).tables()
        self.assertEqual(sleep.call_count,1)
        self.assertTrue(all(days==35 for days in aws.backups.values()))


class DistinctBrandTests(unittest.TestCase):
    def test_different_cognito_clients_cannot_share_vendor_apex_or_sender(self):
        c = config()
        first = c['applications'][0]
        other = deepcopy(first)
        other.update(id='brand-two', clientName='brand-two-client', vendor='brand-two',
                     rpId='brand-two.test', origins=['https://portal.brand-two.test'],
                     callbackUrls=['https://portal.brand-two.test/callback'],
                     senderIdentity='brand-two@example.test')
        c['applications'].append(other)
        validate(c)
        for field in ('vendor', 'rpId', 'senderIdentity'):
            with self.subTest(field=field):
                bad = deepcopy(c)
                bad['applications'][1][field] = first[field]
                if field == 'rpId':
                    for key in ('origins', 'callbackUrls'):
                        bad['applications'][1][key] = first[key]
                with self.assertRaises(ConfigurationError):
                    validate(bad)


class NonOverlappingApexTests(unittest.TestCase):
    def test_overlapping_brand_apexes_cannot_admit_another_clients_passkey_origin(self):
        c = config()
        first = c['applications'][0]
        other = deepcopy(first)
        other.update(id='brand-two', clientName='brand-two-client', vendor='brand-two',
                     rpId='app.' + first['rpId'], senderIdentity='brand-two@example.test')
        other['origins'] = ['https://portal.' + other['rpId']]
        other['callbackUrls'] = [other['origins'][0] + '/callback']
        c['applications'].append(other)
        for apps in (c['applications'], list(reversed(c['applications']))):
            with self.subTest(order=[a['rpId'] for a in apps]):
                with self.assertRaises(ConfigurationError):
                    validate({**c, 'applications': apps})
        # DNS label boundaries matter: sibling brands are independent.
        for app, apex in zip(c['applications'], ('a.example.test', 'b.example.test')):
            app.update(rpId=apex, origins=['https://' + apex], callbackUrls=['https://' + apex + '/callback'])
        validate(c)
