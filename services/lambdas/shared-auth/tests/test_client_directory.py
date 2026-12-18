"""Directory config preserves Workspace reads and accepts Platform's actual layout."""
from copy import deepcopy
import unittest
from test_deployment import config
from deployment.config import validate,ConfigurationError,directory_mapping
from deployment.release import runtime_config
class DirectoryTests(unittest.TestCase):
 def test_legacy_accounting_config_normalizes_to_workspace_defaults_without_mutation(self):
  c=config();table=c['resources'].pop('clientDirectory')['tableName'];c['resources']['clientTable']=table;original=deepcopy(c)
  normalized=validate(c);self.assertEqual(c,original);self.assertNotIn('clientTable',normalized['resources'])
  self.assertEqual(normalized['resources']['clientDirectory'],directory_mapping({'tableName':table}))
 def test_platform_composite_mapping_reaches_runtime_unchanged(self):
  c=config();mapping={'tableName':'Platform-Client','partitionKeyAttribute':'pk','partitionKeyValueTemplate':'CLIENT#{id}','sortKeyAttribute':'sk','sortKeyValue':'ACCOUNT#PROFILE','displayNamePath':'data.displayName'};c['resources']['clientDirectory']=mapping;c=validate(c)
  runtime=runtime_config(c,'us-east-2_Test123',{'portal':'syntheticclient'},{'portal':{'policyStoreId':'store'}},'api','origin','sending')
  self.assertEqual(runtime['clientDirectory'],mapping);self.assertNotIn('clientTable',runtime)
 def test_invalid_mapping_fields_and_ambiguous_legacy_binding_fail_visibly(self):
  mapping=directory_mapping({'tableName':'Platform-Client'});mapping.update(sortKeyAttribute='sk',sortKeyValue='ACCOUNT#PROFILE')
  for field,value in [('tableName','ab'),('partitionKeyAttribute','pk.bad'),('partitionKeyValueTemplate','CLIENT#'),('partitionKeyValueTemplate','{id}{id}'),('partitionKeyValueTemplate','{id}{other}'),('sortKeyAttribute',None),('sortKeyAttribute','clientId'),('sortKeyValue',''),('displayNamePath','data..name'),('displayNamePath','data[0].name'),('unknown',True)]:
   with self.subTest(field=field,value=value):
    c=config();c['resources']['clientDirectory']={**mapping,field:value}
    with self.assertRaises(ConfigurationError):validate(c)
  c=config();c['resources']['clientTable']='duplicate-directory'
  with self.assertRaises(ConfigurationError):validate(c)

 def test_delegation_requires_explicit_same_brand_targets_and_disjoint_business_categories(self):
  c=config();actor=c['applications'][0];actor['managedClientApplications']=['customer'];target=deepcopy(actor);target.update(id='customer',managedClientApplications=[],clientDirectoryConditions=[{'path':'recordType','equals':'ClinicProfile'},{'path':'data.enabled','equals':True}]);c['applications'].append(target)
  normalized=validate(c);self.assertEqual(normalized['applications'][0]['managedClientApplications'],['customer'])
  for mutate in (lambda x:x['applications'][1].update(clientDirectoryConditions=[]),lambda x:x['applications'][1].update(vendor='wrong-brand'),lambda x:x['applications'][0].update(managedClientApplications=['missing'])):
   bad=deepcopy(c);mutate(bad)
   with self.assertRaises(ConfigurationError):validate(bad)
  other=deepcopy(target);other['id']='trust';c['applications'].append(other)
  with self.assertRaises(ConfigurationError):validate(c)
  other['clientDirectoryConditions']=[{'path':'recordType','equals':'CompanyDirectoryProfile'},{'path':'data.context','equals':'trust'}]
  self.assertEqual(len(validate(c)['applications']),3)
 def test_otp_session_does_not_expire_at_three_minutes_while_the_email_promises_ten(self):
  from deployment.config import client_plan
  c=config();self.assertEqual(client_plan(c,c['applications'][0])['AuthSessionValidity']*60,600)
