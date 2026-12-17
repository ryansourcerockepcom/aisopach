from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from deployment.config import ConfigurationError, build_plan, tags
from deployment.foundation import Foundation


def config():
    return json.loads((ROOT / 'project.example.json').read_text())


class PoolAws:
    def __init__(self, settings):
        self.writes = []
        self.function = build_plan(settings)['cognito']['triggers']['PreTokenGenerationConfig']['LambdaArn']
        self.tags = tags(settings)
        self.pool = {
            'Id': 'us-east-2_Fixture123', 'Name': settings['resources']['userPool'],
            'Arn': 'arn:aws:cognito-idp:us-east-2:000000000000:userpool/us-east-2_Fixture123',
            'UserPoolTags': self.tags, 'UsernameConfiguration': {'CaseSensitive': True},
            'AliasAttributes':['email'], 'SchemaAttributes': [{'Name': 'sub', 'Required': True},{'Name':'email','Mutable':True,'Required':False}],
            'AdminCreateUserConfig': {'AllowAdminCreateUserOnly': True},
            'Policies': {'PasswordPolicy': {'MinimumLength': 20}},
            'LambdaConfig': {'PostAuthentication': self.function},
            'DeletionProtection': 'ACTIVE', 'UserPoolTier': 'LITE', 'MfaConfiguration': 'OFF',
        }

    def call(self, service, operation, payload):
        if operation == 'list-user-pools':
            return {'UserPools': [{'Id': self.pool['Id'], 'Name': self.pool['Name']}]}
        if operation == 'describe-user-pool':
            return {'UserPool': deepcopy(self.pool)}
        if operation == 'update-user-pool':
            self.writes.append(deepcopy(payload))
            self.pool.update({key: deepcopy(value) for key, value in payload.items() if key != 'UserPoolId'})
            return {}
        if operation == 'get-function':
            return {'Tags': self.tags, 'Configuration': {'FunctionArn': self.function,
                    'Runtime': 'provided.al2023', 'Architectures': ['arm64']}}
        raise AssertionError(f'Unexpected operation {service}:{operation}')


class CognitoTokenDeploymentTests(unittest.TestCase):
    def test_essentials_v2_binding_converges_and_preserves_other_pool_configuration(self):
        settings = config()
        aws = PoolAws(settings)
        deployer = Foundation(settings, aws)
        original_policy = deepcopy(aws.pool['Policies'])
        pool = deployer.pool()
        binding = deployer.bind_pre_token(pool['poolId'])
        self.assertEqual(aws.pool['UserPoolTier'], 'ESSENTIALS')
        self.assertEqual(binding['LambdaVersion'], 'V2_0')
        self.assertEqual(binding['LambdaArn'],'arn:aws:lambda:us-east-2:000000000000:function:example-dev-auth-triggers')
        self.assertEqual(aws.pool['Policies'], original_policy)
        self.assertEqual(aws.pool['LambdaConfig']['PostAuthentication'], aws.function)
        writes = deepcopy(aws.writes)
        deployer.pool()
        deployer.bind_pre_token(pool['poolId'])
        self.assertEqual(aws.writes, writes)

    def test_foreign_pre_token_binding_is_not_replaced(self):
        settings = config()
        aws = PoolAws(settings)
        aws.pool['UserPoolTier'] = 'ESSENTIALS'
        aws.pool['LambdaConfig']['PreTokenGeneration'] = 'arn:aws:lambda:us-east-2:000000000000:function:foreign'
        with self.assertRaises(ConfigurationError):
            Foundation(settings, aws).bind_pre_token(aws.pool['Id'])
        self.assertFalse(aws.writes)

    def test_password_srp_and_admin_password_flows_are_excluded_from_the_client_contract(self):
        plan = build_plan(config())
        self.assertEqual(set(plan['cognito']['client']['ExplicitAuthFlows']),
                         {'ALLOW_CUSTOM_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'})
        self.assertFalse(plan['cognito']['client']['AllowedOAuthFlowsUserPoolClient'])
        self.assertEqual(plan['cognito']['pool']['UserPoolTier'], 'ESSENTIALS')


if __name__ == '__main__':
    unittest.main()

class CognitoServiceRepresentationTests(unittest.TestCase):
    def test_live_cognito_omits_empty_write_attributes_without_changing_the_client_request(self):
        from deployment.config import client_matches
        desired=build_plan(config())['cognito']['client'];actual=deepcopy(desired);actual.pop('WriteAttributes');actual.pop('GenerateSecret')
        self.assertTrue(client_matches(actual,desired))
        actual['WriteAttributes']=['email'];self.assertFalse(client_matches(actual,desired))
