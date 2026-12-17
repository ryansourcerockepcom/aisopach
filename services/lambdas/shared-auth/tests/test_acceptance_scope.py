"""Cleanup preserves ownership; only explicit abandonment lifts the success gate."""
from pathlib import Path
from unittest.mock import patch
import json,sys,tempfile,unittest
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from deployment import acceptance
from deployment.config import ConfigurationError
class GuardOnly:
 def __init__(self,_):pass
 def guard(self):return {'Account':acceptance.ACCOUNT}
 def call(self,*_args,**_kwargs):raise AssertionError('Cloud operation before acceptance gate')
class AcceptanceScopeTests(unittest.TestCase):
 def test_cleanup_rejects_unpassed_acceptance_before_any_resource_operation(self):
  with tempfile.TemporaryDirectory()as directory:
   p=Path(directory);(p/'resources.json').write_text('{}');(p/'live-acceptance.json').write_text(json.dumps({'passed':False}))
   with patch.object(acceptance,'DIRECTORY',p),patch.object(acceptance,'load',return_value={}),patch.object(acceptance,'Aws',GuardOnly):
    with self.assertRaises(ConfigurationError):acceptance.cleanup()

class OwnedPoolAws:
 def __init__(self,config):self.config=config;self.calls=[];self.exists=True
 def guard(self):return {'Account':acceptance.ACCOUNT}
 def call(self,service,operation,payload=None,**kwargs):
  from deployment.aws import AwsError
  self.calls.append((service,operation))
  if (service,operation)==('cognito-idp','describe-user-pool'):
   if not self.exists:raise AwsError(service,operation,'ResourceNotFoundException')
   return {'UserPool':{'Name':acceptance.PREFIX,'UserPoolTags':acceptance.tags(self.config),'DeletionProtection':'ACTIVE'}}
  if (service,operation)==('cognito-idp','update-user-pool'):return {}
  if (service,operation)==('cognito-idp','delete-user-pool'):self.exists=False;return {}
  if service=='secretsmanager':raise AwsError(service,operation,'ResourceNotFoundException')
  if (service,operation)==('logs','describe-log-groups'):return {'logGroups':[]}
  raise AssertionError((service,operation))

class AbandonTests(unittest.TestCase):
 def fixture(self,path):
  with patch.object(acceptance,'DIRECTORY',path):config=acceptance.prepare()
  receipt={'accountId':acceptance.ACCOUNT,'region':acceptance.REGION,'ownerId':config['ownerId'],'pool':{'poolId':'us-east-2_test'},'functions':{},'tables':{},'stores':{},'runtimeConfig':{'origin':{'originSecretArn':'arn:aws:secretsmanager:us-east-2:486553676298:secret:shared-tools-temp-auth-origin'}}}
  (path/'resources.json').write_text(json.dumps(receipt))
  return config,receipt
 def test_abandon_removes_owned_stack_without_a_passed_or_present_acceptance_record(self):
  for evidence in (None,{'passed':False}):
   with self.subTest(evidence=evidence),tempfile.TemporaryDirectory()as directory:
    path=Path(directory);config,_=self.fixture(path);aws=OwnedPoolAws(config)
    if evidence is not None:(path/'live-acceptance.json').write_text(json.dumps(evidence))
    with patch.object(acceptance,'DIRECTORY',path),patch.object(acceptance,'Aws',return_value=aws):
     with self.assertRaises((ConfigurationError,FileNotFoundError)):acceptance.cleanup()
     self.assertEqual(aws.calls,[])
     result=acceptance.cleanup(abandon=True)
    self.assertTrue(result['poolDeleted']);self.assertTrue(result['abandoned']);self.assertFalse(aws.exists)
 def test_abandon_still_refuses_wrong_receipt_account_owner_or_foreign_resource_tags(self):
  for case in ('account','owner','tags'):
   with self.subTest(case=case),tempfile.TemporaryDirectory()as directory:
    path=Path(directory);config,receipt=self.fixture(path);aws=OwnedPoolAws(config)
    if case=='account':receipt['accountId']='000000000000'
    elif case=='owner':receipt['ownerId']='different-owner'
    else:aws.config={**config,'ownerId':'different-owner'}
    (path/'resources.json').write_text(json.dumps(receipt))
    with patch.object(acceptance,'DIRECTORY',path),patch.object(acceptance,'Aws',return_value=aws):
     with self.assertRaises(ConfigurationError):acceptance.cleanup(abandon=True)
    self.assertTrue(aws.exists)
    self.assertFalse(any(operation.startswith(('delete-','update-'))for _,operation in aws.calls))
