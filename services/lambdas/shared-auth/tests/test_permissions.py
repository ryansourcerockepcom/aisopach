from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from deployment.config import ConfigurationError, validate
from deployment.permissions import reconcile


def config():
    return json.loads((ROOT / 'project.example.json').read_text())


class PermissionsAws:
    def __init__(self):
        self.stores, self.schemas, self.policies, self.writes = {}, {}, {}, []

    def call(self, service, operation, payload):
        assert service == 'verifiedpermissions'
        if operation == 'list-policy-stores':
            return {'policyStores': [{'policyStoreId': key, 'description': item['description']}
                                    for key, item in self.stores.items()]}
        if operation == 'create-policy-store':
            key = f'synthetic{len(self.stores)}'
            self.stores[key] = {**deepcopy(payload), 'policyStoreId': key,
                'arn': f'arn:aws:verifiedpermissions::000000000000:policy-store/{key}'}
            self.policies[key] = {}
            self.writes.append(operation)
            return {'policyStoreId': key}
        if operation == 'get-policy-store':
            return deepcopy(self.stores[payload['policyStoreId']])
        if operation == 'list-tags-for-resource':
            key = payload['resourceArn'].split('/')[-1]
            return {'tags': self.stores[key]['tags']}
        key = payload['policyStoreId']
        if operation == 'get-schema':
            return {'schema': json.dumps(self.schemas.get(key, {}))}
        if operation == 'put-schema':
            self.schemas[key] = json.loads(payload['definition']['cedarJson'])
            self.writes.append(operation)
            return {}
        if operation == 'list-policies':
            return {'policies': [{'policyId': item} for item in self.policies[key]]}
        if operation == 'get-policy':
            return {'definition': deepcopy(self.policies[key][payload['policyId']])}
        if operation == 'create-policy':
            policy_id = f'policy{len(self.policies[key])}'
            self.policies[key][policy_id] = deepcopy(payload['definition'])
            self.writes.append(operation)
            return {'policyId': policy_id}
        if operation == 'update-policy':
            self.policies[key][payload['policyId']] = deepcopy(payload['definition'])
            self.writes.append(operation)
            return {}
        raise AssertionError(operation)


class PermissionDeploymentTests(unittest.TestCase):
    def test_owned_avp_rerun_does_not_duplicate_stores_or_policies(self):
        aws = PermissionsAws()
        first = reconcile(validate(config()), aws)
        writes = list(aws.writes)
        second = reconcile(validate(config()), aws)
        self.assertEqual(first, second)
        self.assertEqual(aws.writes, writes)

    def test_foreign_named_store_is_not_adopted_or_changed(self):
        settings, aws = validate(config()), PermissionsAws()
        reconcile(settings, aws)
        next(iter(aws.stores.values()))['tags']['shared-tools:owner'] = 'foreign'
        writes = list(aws.writes)
        with self.assertRaises(ConfigurationError):
            reconcile(settings, aws)
        self.assertEqual(aws.writes, writes)

    def test_unexpected_policy_prevents_silent_permission_retention_or_deletion(self):
        settings, aws = validate(config()), PermissionsAws()
        reconcile(settings, aws)
        next(iter(aws.policies.values()))['foreign'] = {
            'static': {'description': 'unexpected', 'statement': 'permit(principal,action,resource);'}}
        writes = list(aws.writes)
        with self.assertRaises(ConfigurationError):
            reconcile(settings, aws)
        self.assertEqual(aws.writes, writes)

    def test_role_permissions_cannot_cross_the_app_client_scope_contract(self):
        settings = config()
        settings['applications'][0]['clientRolePermissions']['Admin'] = ['ManageAppUsers']
        with self.assertRaises(ConfigurationError):
            validate(settings)


if __name__ == '__main__':
    unittest.main()
