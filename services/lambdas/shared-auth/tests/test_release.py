"""Native artifact and configuration boundaries; all AWS responses are synthetic."""
from copy import deepcopy
from pathlib import Path
import base64
import hashlib
import json
import sys
import tempfile
import unittest
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from deployment.config import load,validate,build_plan,ConfigurationError,tags
from deployment.release import runtime_config,lambda_function
from deployment.artifacts import elf
from deployment.aws import AwsError
from deployment.permissions import reconcile
from test_permissions import PermissionsAws


def config():return load(ROOT/'project.example.json')


class LambdaAws:
    def __init__(self):self.function=None;self.writes=[]
    def call(self,service,op,payload):
        assert service=='lambda'
        if op=='get-function':
            if self.function is None:raise AwsError(service,op,'ResourceNotFoundException')
            return deepcopy(self.function)
        self.writes.append(op)
        if op=='create-function':
            fields={k:deepcopy(v)for k,v in payload.items()if k not in ('FunctionName','Code','Tags')}
            fields.update(FunctionArn='arn:aws:lambda:us-east-2:000000000000:function:'+payload['FunctionName'],State='Active',LastUpdateStatus='Successful',RevisionId='revision',CodeSha256=base64.b64encode(hashlib.sha256(base64.b64decode(payload['Code']['ZipFile'])).digest()).decode())
            self.function={'Tags':payload['Tags'],'Configuration':fields};return {}
        if op=='update-function-configuration':self.function['Configuration'].update({k:v for k,v in payload.items()if k!='FunctionName'});return {}
        if op=='update-function-code':self.function['Configuration'].update(CodeSha256=base64.b64encode(hashlib.sha256(base64.b64decode(payload['ZipFile'])).digest()).decode(),Architectures=payload['Architectures']);return {}
        raise AssertionError(op)


class ReleaseTests(unittest.TestCase):
    def test_python_runtime_config_matches_the_fixture_consumed_by_rust(self):
        c=config();actual=runtime_config(c,'us-east-2_Synthetic123',{'portal':'syntheticclient'},{'portal':{'policyStoreId':'synthetic-store'}},'syntheticapi','arn:aws:secretsmanager:us-east-2:000000000000:secret:origin','arn:aws:secretsmanager:us-east-2:000000000000:secret:sending')
        self.assertEqual(actual,json.loads((ROOT/'fixtures/runtime-config.example.json').read_text()))
        c['email']={'provider':'ses'}
        validate(c)
        ses=runtime_config(c,'us-east-2_Synthetic123',{'portal':'syntheticclient'},{'portal':{'policyStoreId':'synthetic-store'}},'syntheticapi','arn:aws:secretsmanager:us-east-2:000000000000:secret:origin')
        self.assertEqual(ses['email'],c['email']);self.assertNotIn('mailgun',ses)

    def test_workspace_indexes_and_ttl_replace_the_rejected_prototype_layout(self):
        c=config();table=build_plan(c)['tables']['auth']
        indexes={i['IndexName']:i for i in table['create']['GlobalSecondaryIndexes']}
        self.assertEqual(set(indexes),{'email-index','credentialId-index'})
        self.assertEqual(indexes['email-index']['KeySchema'],[{'AttributeName':'email','KeyType':'HASH'},{'AttributeName':'sk','KeyType':'RANGE'}])
        self.assertEqual(table['ttlAttribute'],'ttl')
        with self.assertRaises(ConfigurationError):validate({**c,'email':{'provider':'ses','senderIdentity':'verification@example.com','apiKeySecretName':'unused'}})

    def test_lambda_rerun_preserves_native_artifact_and_refuses_a_foreign_name(self):
        c=config();aws=LambdaAws()
        with tempfile.TemporaryDirectory()as tmp:
            p=Path(tmp)/'artifact.zip';p.write_bytes(b'synthetic-zip')
            digest=base64.b64encode(hashlib.sha256(p.read_bytes()).digest()).decode()
            kwargs=(aws,c,c['resources']['apiFunction'],'arn:aws:iam::000000000000:role/synthetic',p,digest)
            first=lambda_function(*kwargs);writes=list(aws.writes);self.assertEqual(lambda_function(*kwargs),first);self.assertEqual(aws.writes,writes)
            aws.function['Tags']['shared-tools:owner']='foreign'
            with self.assertRaises(ConfigurationError):lambda_function(*kwargs)
            self.assertEqual(aws.writes,writes)
        self.assertFalse(elf(b'#!/usr/bin/env node'))

    def test_two_applications_can_share_one_explicit_policy_store_without_policy_name_collisions(self):
        c=config();aws=PermissionsAws();first=reconcile(c,aws);store=first['portal']['policyStoreId'];c['applications'][0]['policyStoreId']=store
        other=deepcopy(c['applications'][0]);other.update(id='another');c['applications'].append(other)
        result=reconcile(validate(c),aws);self.assertEqual(result['portal'],result['another'])
        self.assertTrue(any(p['static']['description'].startswith('another:')for p in aws.policies[store].values()))
        writes=list(aws.writes);reconcile(c,aws);self.assertEqual(aws.writes,writes)

class ConsumerVerificationTests(unittest.TestCase):
    def fixture(self):
        from test_deployment import TableAws
        from test_cognito_tokens import PoolAws
        from deployment.foundation import Foundation
        from deployment.config import client_plan
        import hashlib
        c=config();tables=TableAws(c);table_receipt=Foundation(c,tables).tables();pool=PoolAws(c).pool
        pool['UserPoolTier']='ESSENTIALS';pool['LambdaConfig']=build_plan(c)['cognito']['triggers']
        class Reader:
            def guard(self):return {'Account':c['aws']['accountId']}
            def call(self,service,op,payload):
                if service=='dynamodb':return tables.call(service,op,payload)
                if service=='cognito-idp' and op=='describe-user-pool':return {'UserPool':pool}
                if service=='cognito-idp' and op=='describe-user-pool-client':return {'UserPoolClient':client_plan(c,c['applications'][0])}
                if service=='lambda':return {'Tags':tags(c),'Configuration':{'CodeSha256':'synthetic','Runtime':'provided.al2023','Architectures':['arm64']}}
                raise AssertionError((service,op))
        receipt={'configurationSha256':hashlib.sha256(json.dumps(c,sort_keys=True).encode()).hexdigest(),'accountId':c['aws']['accountId'],'region':c['aws']['region'],'poolId':pool['Id'],'tables':table_receipt,'clients':{'portal':'syntheticclient'},'artifactSha256':{key:'synthetic'for key in ['auth-api','auth-triggers','origin-authorizer']}}
        return c,Reader(),receipt,pool,tables
    def test_consumer_verify_accepts_required_email_alias_and_stream_and_refuses_drift(self):
        from deployment.release import verify
        c,aws,r,pool,tables=self.fixture();self.assertTrue(verify(c,aws,r)['resourceReadback'])
        pool['AliasAttributes']=[]
        with self.assertRaises(ConfigurationError):verify(c,aws,r)
        pool['AliasAttributes']=['email'];tables.tables[c['resources']['authTable']]['StreamSpecification']['StreamViewType']='KEYS_ONLY'
        with self.assertRaises(ConfigurationError):verify(c,aws,r)

class PortalClientTests(unittest.TestCase):
    def test_two_applications_share_one_cognito_client_while_retaining_distinct_permission_stores(self):
        from deployment.release import clients
        c=config();other=deepcopy(c['applications'][0]);other.update(id='client-app',name='Client Portal');c['applications'].append(other);validate(c)
        class Directory:
            def __init__(self):self.clients={};self.creates=0
            def call(self,service,operation,payload):
                if operation=='list-user-pool-clients':return {'UserPoolClients':[]}
                if operation=='create-user-pool-client':
                    self.creates+=1;value={**payload,'ClientId':'sharedclient'};self.clients['sharedclient']=value;return {'UserPoolClient':value}
                if operation=='describe-user-pool-client':return {'UserPoolClient':self.clients[payload['ClientId']]}
                raise AssertionError(operation)
        directory=Directory();result=clients(directory,c,'pool');self.assertEqual(directory.creates,1);self.assertEqual(result,{'portal':'sharedclient','client-app':'sharedclient'})
        stores=build_plan(c)['permissionStores'];self.assertEqual(len(stores),2);self.assertEqual({store['applicationId'] for store in stores},{'portal','client-app'})

class DnsReplayTests(unittest.TestCase):
    def test_consumer_dns_replay_accepts_route53_canonical_names_and_refuses_other_targets(self):
        from deployment.release import dns_record
        record={'Name':'api.test.auxilar.com','Type':'A','AliasTarget':{'DNSName':'d-example.execute-api.us-east-2.amazonaws.com','HostedZoneId':'ZONE','EvaluateTargetHealth':False}}
        class Dns:
            def __init__(self):self.actual=deepcopy(record);self.actual['Name']+='.';self.actual['AliasTarget']['DNSName']+='.'
            def call(self,service,op,payload):
                assert op=='list-resource-record-sets','Existing DNS must not be rewritten'
                return {'ResourceRecordSets':[self.actual]}
        aws=Dns();dns_record(aws,'ZONE',record)
        aws.actual['AliasTarget']['DNSName']='foreign.example.com.'
        with self.assertRaises(ConfigurationError):dns_record(aws,'ZONE',record)
