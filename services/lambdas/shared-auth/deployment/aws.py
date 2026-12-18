"""AWS CLI transport. Credentials and secret material never become command arguments."""
from __future__ import annotations

import json
import os
import re
import subprocess

from .config import require
from .request_transport import request


class AwsError(RuntimeError):
    def __init__(self, service, operation, code, *, role_propagation=False):
        self.service, self.operation, self.code = service, operation, code
        self.role_propagation = role_propagation
        super().__init__(f'{service}:{operation} failed ({code})')


class Aws:
    def __init__(self, config):
        self.config = config

    def call(self, service, operation, payload=None, *, region=None, waiter=None):
        require(not any(name.startswith('AWS_ENDPOINT_URL') and value
                        for name, value in os.environ.items()),
                'AWS endpoint overrides are not permitted for deployment')
        command = ['aws', service, operation, *([waiter] if waiter else []),
                   '--profile', self.config['aws']['profile'],
                   '--region', region or self.config['aws']['region'],
                   '--output', 'json', '--no-cli-pager', '--no-cli-auto-prompt',
                   '--cli-binary-format', 'base64']
        sensitive = bool(payload and any(field in payload for field in ('SecretString','SecretBinary','Password','TemporaryPassword')))
        result = request(command,payload or {},sensitive=sensitive)
        if result.returncode:
            found = re.search(r'An error occurred \(([^)]+)\)', result.stderr)
            # Provider errors can include request values. Expose the actual operation
            # and error code, without echoing a Mailgun key or an entire request.
            raise AwsError(service, operation, found.group(1) if found else 'CommandFailed',
                           role_propagation='The role defined for the function cannot be assumed by Lambda' in result.stderr)
        try:
            return json.loads(result.stdout or '{}')
        except json.JSONDecodeError as error:
            raise AwsError(service, operation, 'InvalidJsonResponse') from error

    def guard(self):
        identity = self.call('sts', 'get-caller-identity')
        require(identity.get('Account') == self.config['aws']['accountId'],
                'AWS profile resolves to a different account; no deployment was started')
        require(identity.get('Arn', '').startswith('arn:aws:'),
                'This release supports the commercial AWS partition only')
        return identity


def absent(aws, service, operation, payload, codes):
    try:
        return aws.call(service, operation, payload)
    except AwsError as error:
        if error.code in codes:
            return None
        raise


def owned(actual_tags, expected_tags, resource):
    if isinstance(actual_tags, list):
        actual_tags = {item['Key']: item['Value'] for item in actual_tags}
    require(isinstance(actual_tags, dict)
            and all(actual_tags.get(key) == value for key, value in expected_tags.items()),
            f'Refusing to adopt or modify unowned resource {resource}')
