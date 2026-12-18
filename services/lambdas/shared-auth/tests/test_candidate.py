"""Unreleased consumer builds require one concrete human-approved source/config/pool."""
from copy import deepcopy
import unittest
from unittest.mock import patch
from test_deployment import config
from deployment.candidate import proposal,validate_approval,verify_pool
from deployment.config import ConfigurationError,tags
from deployment import release

class CandidateTests(unittest.TestCase):
 def approved(self):
  c=config();c['exampleOnly']=False;c['environment']='beta';p=proposal(c,'us-east-2_Fixture123');p.update(approved=True,approvedBy='Christian',authorityReference='Synthetic human ruling for test only');return c,p
 def test_unapproved_or_changed_candidate_is_refused_before_account_guard_or_cloud_calls(self):
  c,p=self.approved();built={'sourceSha256':p['sourceSha256']}
  class NoCloud:
   def guard(self):raise AssertionError('Account access before candidate approval')
  bads=[]
  for field,value in [('approved',False),('sourceSha256','wrong'),('configSha256','wrong'),('authorityReference',None)]:
   bad=deepcopy(p);bad[field]=value;bads.append(bad)
  bad=deepcopy(p);bad['target']['environment']='dev';bads.append(bad)
  for bad in bads:
   with patch.object(release,'verify_build',return_value=built),self.assertRaises(ConfigurationError):release.apply(c,NoCloud(),candidate_approval=bad)
  self.assertEqual(validate_approval(c,built,p),p)
  changed=deepcopy(c);changed['branding']['name']='Changed'
  with self.assertRaises(ConfigurationError):validate_approval(changed,built,p)
 def test_candidate_must_use_the_exact_owned_existing_protected_pool(self):
  c,p=self.approved()
  class ReadOnlyPool:
   def __init__(self,pool):self.pool=pool
   def call(self,service,operation,payload):
    assert (service,operation)==('cognito-idp','describe-user-pool');assert payload=={'UserPoolId':p['target']['poolId']};return {'UserPool':self.pool}
  pool={'Id':p['target']['poolId'],'Name':c['resources']['userPool'],'Arn':'arn:aws:cognito-idp:us-east-2:000000000000:userpool/'+p['target']['poolId'],'UserPoolTags':tags(c),'DeletionProtection':'ACTIVE'}
  self.assertEqual(verify_pool(c,ReadOnlyPool(pool),p),p['target']['poolId'])
  for field,value in [('Name','other'),('Arn','wrong-account'),('UserPoolTags',{}),('DeletionProtection','INACTIVE')]:
   with self.subTest(field=field),self.assertRaises(ConfigurationError):verify_pool(c,ReadOnlyPool({**pool,field:value}),p)

 def test_candidate_pool_disappearance_or_same_name_replacement_cannot_create_or_update_a_pool(self):
  from deployment.foundation import Foundation
  c,p=self.approved()
  class NoMutation:
   def __init__(self,pools):self.pools=pools
   def call(self,service,operation,payload):
    assert operation=='list-user-pools','Unexpected operation before exact pool check';return {'UserPools':self.pools}
  for pools in ([],[{'Id':'us-east-2_Other123','Name':c['resources']['userPool']}]):
   with self.assertRaises(ConfigurationError):Foundation(c,NoMutation(pools)).pool(p['target']['poolId'])

 def test_source_changes_during_native_build_cannot_stamp_an_older_binary_as_the_new_candidate(self):
  import json,tempfile
  from pathlib import Path
  from deployment import artifacts
  pin=json.loads((artifacts.ROOT/'build-toolchain.json').read_text())
  def local(command,**kwargs):
   if command[:2]==['rustup','run']:return pin['rustc']
   if command[:2]==['rustup','target']:return pin['target']
   if command==['cargo','lambda','--version']:return pin['cargoLambda']
   return '/synthetic/compiler'if command[:2]==['rustup','which']else ''
  with tempfile.TemporaryDirectory()as directory:
   root=Path(directory);(root/'build-toolchain.json').write_text(json.dumps(pin))
   for binary in artifacts.BINARIES:
    handler=root/'runtime/src/bin'/f'{binary}.rs';handler.parent.mkdir(parents=True,exist_ok=True);handler.write_text('fn main() {}')
    bootstrap=root/'runtime/target/lambda'/binary/'bootstrap';bootstrap.parent.mkdir(parents=True);data=bytearray(24);data[:6]=b'\x7fELF\x02\x01';data[18:20]=(183).to_bytes(2,'little');bootstrap.write_bytes(data)
   with patch.object(artifacts,'ROOT',root),patch.object(artifacts,'PRIVATE',root/'private'),patch.object(artifacts,'run',side_effect=local),patch.object(artifacts,'source_digest',side_effect=['before-source','after-source']),self.assertRaises(ConfigurationError):artifacts.build()
   self.assertFalse((root/'private/build.json').exists())
