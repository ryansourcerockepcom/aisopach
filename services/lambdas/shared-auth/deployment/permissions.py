"""Project-owned AVP stores and explicit Auth operation/role bindings."""
from __future__ import annotations

import json
import uuid

from .aws import AwsError, owned
from .config import require, tags

SELF_ACTIONS = ('ReadProfile', 'UpdateProfile', 'ListPasskeys', 'RegisterPasskey',
                'RemovePasskey', 'ChangeEmail', 'SelectClient', 'EndSession')
APP_ACTIONS = ('ReadAppUsers', 'ManageAppUsers')
CLIENT_ACTIONS = ('ReadClientUsers', 'ManageClientUsers')


def schema():
    fields = {
        'User': {'enabled': 'Boolean', 'userId': 'String', 'appId': 'String',
                 'clientId': 'String', 'roles': {'type': 'Set', 'element': {'type': 'String'}}},
        'Resource': {'appId': 'String', 'clientId': 'String', 'subjectId': 'String'},
    }
    entities = {}
    for name, attributes in fields.items():
        entities[name] = {'shape': {'type': 'Record', 'attributes': {
            key: {**({'type': value} if isinstance(value, str) else value), 'required': True}
            for key, value in attributes.items()}}}
    return {'Authentication': {'entityTypes': entities, 'actions': {
        action: {'appliesTo': {'principalTypes': ['User'], 'resourceTypes': ['Resource'],
                              'context': {'type': 'Record', 'attributes': {}}}}
        for action in (*SELF_ACTIONS, *APP_ACTIONS, *CLIENT_ACTIONS)}}}


def policy(name, app_id, actions, extra):
    action_set = ', '.join(f'Authentication::Action::{json.dumps(action)}' for action in actions)
    return {'name': name, 'statement': f'''permit (
    principal is Authentication::User,
    action in [{action_set}],
    resource is Authentication::Resource
) when {{
    principal.enabled && principal.appId == {json.dumps(app_id)} &&
    resource.appId == {json.dumps(app_id)} && {extra}
}};'''}


def store_plans(config):
    result = []
    owner = uuid.UUID(config['ownerId'])
    for app in config['applications']:
        policies = [policy('self', app['id'], SELF_ACTIONS, 'principal.userId == resource.subjectId')]
        for field, boundary in (('appRolePermissions', 'app'), ('clientRolePermissions', 'client')):
            for role, actions in sorted(app[field].items()):
                if not actions:
                    continue
                scope = ('principal.clientId == "" && resource.clientId == ""'
                         if boundary == 'app' else
                         'resource.clientId != "" && principal.clientId == resource.clientId')
                policies.append(policy(f'{boundary}-{role}', app['id'], actions,
                    scope + f' && principal.roles.contains({json.dumps(role)})'))
        for item in policies:
            item['name'] = app['id'] + ':' + item['name']
        result.append({
            'applicationIds': [app['id']], 'configuredPolicyStoreId': app['policyStoreId'],
            'applicationId': app['id'], 'schema': schema(), 'policies': policies,
            'create': {
                'clientToken': str(uuid.uuid5(owner, 'Authentication:store:' + app['id'])),
                'description': f'{config["project"]}-{config["environment"]}-Authentication-{app["id"]}',
                'validationSettings': {'mode': 'STRICT'}, 'deletionProtection': 'ENABLED',
                'tags': tags(config),
            },
        })
    grouped = {}
    for plan in result:
        key = plan['configuredPolicyStoreId'] or ('new:' + plan['applicationId'])
        if key in grouped:
            grouped[key]['applicationIds'] += plan['applicationIds']
            grouped[key]['policies'] += plan['policies']
        else:
            grouped[key] = plan
    return list(grouped.values())


def pages(aws, operation, base, field):
    token, result = None, []
    while True:
        response = aws.call('verifiedpermissions', operation,
                            {**base, 'maxResults': 50, **({'nextToken': token} if token else {})})
        result.extend(response.get(field, []))
        token = response.get('nextToken')
        if not token:
            return result


def reconcile(config, aws):
    desired = store_plans(config)
    stores = pages(aws, 'list-policy-stores', {}, 'policyStores')
    result = {}
    for plan in desired:
        create = plan['create']
        configured = plan['configuredPolicyStoreId']
        found = ([{'policyStoreId': configured}] if configured else
                 [item for item in stores if item.get('description') == create['description']])
        require(len(found) <= 1, 'Ambiguous Authentication policy store description')
        if found:
            store_id = found[0]['policyStoreId']
        else:
            store_id = aws.call('verifiedpermissions', 'create-policy-store', create)['policyStoreId']
        actual = aws.call('verifiedpermissions', 'get-policy-store', {'policyStoreId': store_id})
        arn = actual['arn']
        require(arn.startswith(f'arn:aws:verifiedpermissions::{config["aws"]["accountId"]}:policy-store/'),
                'AVP returned a store outside the configured account')
        owned(aws.call('verifiedpermissions', 'list-tags-for-resource', {'resourceArn': arn}).get('tags'),
              tags(config), create['description'])
        require(actual.get('validationSettings', {}).get('mode') == 'STRICT'
                and actual.get('deletionProtection') == 'ENABLED',
                'Existing policy store protection or validation differs')
        try:
            existing_schema = aws.call('verifiedpermissions', 'get-schema', {'policyStoreId': store_id})
            existing_schema = json.loads(existing_schema['schema'])
        except AwsError as error:
            if error.code != 'ResourceNotFoundException':
                raise
            existing_schema = None
        listed = pages(aws, 'list-policies', {'policyStoreId': store_id}, 'policies')
        existing = {}
        for item in listed:
            full = aws.call('verifiedpermissions', 'get-policy', {
                'policyStoreId': store_id, 'policyId': item['policyId']})
            definition = full.get('definition', {}).get('static')
            require(definition is not None, 'Unexpected policy template in Authentication-owned store')
            name = definition.get('description')
            require(name not in existing, 'Duplicate Authentication policy description')
            existing[name] = (item['policyId'], definition)
        desired_names = {item['name'] for item in plan['policies']}
        require(set(existing).issubset(desired_names),
                'Unexpected existing policy; refusing silent permission retention or deletion')
        if existing_schema != plan['schema']:
            aws.call('verifiedpermissions', 'put-schema', {'policyStoreId': store_id,
                'definition': {'cedarJson': json.dumps(plan['schema'], separators=(',', ':'))}})
        for item in plan['policies']:
            definition = {'description': item['name'], 'statement': item['statement']}
            if item['name'] not in existing:
                aws.call('verifiedpermissions', 'create-policy', {
                    'policyStoreId': store_id,
                    'clientToken': str(uuid.uuid5(uuid.UUID(config['ownerId']),
                                                 f'Authentication:{store_id}:{item["name"]}')),
                    'definition': {'static': definition}})
            elif existing[item['name']][1] != definition:
                aws.call('verifiedpermissions', 'update-policy', {
                    'policyStoreId': store_id, 'policyId': existing[item['name']][0],
                    'definition': {'static': definition}})
        for app_id in plan['applicationIds']:
            result[app_id] = {'policyStoreId': store_id, 'policyStoreArn': arn}
    return result
