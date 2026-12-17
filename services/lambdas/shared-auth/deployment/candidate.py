"""Explicit operator approval for one unreleased source/configuration and existing pool.

A generated proposal is unapproved. This file does not grant authority or change
release readiness; the human ruling must exist before approval is recorded.
"""
from copy import deepcopy
import hashlib
import json
import re
from .config import closed,require,text,tags
from .aws import owned
from .artifacts import source_digest


def config_digest(config):
    return hashlib.sha256(json.dumps(config,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def proposal(config,pool_id):
    require(isinstance(pool_id,str) and re.fullmatch(re.escape(config['aws']['region'])+r'_[A-Za-z0-9]+',pool_id),'Candidate requires an exact existing pool ID in its configured region')
    return {'schemaVersion':1,'purpose':'authentication-bugfix-acceptance','approved':False,'approvedBy':None,'authorityReference':None,
            'sourceSha256':source_digest(),'configSha256':config_digest(config),
            'target':{'project':config['project'],'environment':config['environment'],'ownerId':config['ownerId'],
                      'aws':deepcopy(config['aws']),'poolName':config['resources']['userPool'],'poolId':pool_id},
            'scope':'Apply and verify this exact candidate to the existing named consumer pool; no teardown or release approval'}


def validate_approval(config,built,approval):
    require(isinstance(approval,dict) and isinstance(approval.get('target'),dict),'Candidate approval requires a target object')
    expected=proposal(config,approval['target'].get('poolId'))
    closed(approval,expected,'Candidate approval')
    require(type(approval['schemaVersion']) is int and approval['schemaVersion']==1 and approval['purpose']==expected['purpose'] and approval['scope']==expected['scope'],'Unsupported candidate approval scope')
    require(approval['approved'] is True,'Candidate proposal is not approved; record the explicit human ruling before applying')
    text(approval['approvedBy'],'candidate approver',120);text(approval['authorityReference'],'candidate authority reference',512)
    require(approval['sourceSha256']==expected['sourceSha256']==built['sourceSha256'],'Candidate approval/build source differs')
    require(approval['configSha256']==expected['configSha256'] and approval['target']==expected['target'],'Candidate approval configuration/target differs')
    return deepcopy(approval)


def verify_pool(config,aws,approval):
    pool=aws.call('cognito-idp','describe-user-pool',{'UserPoolId':approval['target']['poolId']})['UserPool']
    require(pool.get('Id')==approval['target']['poolId'] and pool.get('Name')==config['resources']['userPool'],'Candidate existing pool identity differs')
    require(pool.get('Arn')==f'arn:aws:cognito-idp:{config["aws"]["region"]}:{config["aws"]["accountId"]}:userpool/{pool["Id"]}','Candidate pool account/region differs')
    owned(pool.get('UserPoolTags'),tags(config),'candidate pool')
    require(pool.get('DeletionProtection')=='ACTIVE','Candidate pool deletion protection is not active')
    return pool['Id']
