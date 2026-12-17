#!/usr/bin/env python3
"""Disposable real consumer deploy/verify on the approved Darice test subdomain."""
import argparse,json
from deployment.consumer_acceptance import prepare,hosting,consumer_apply,cleanup,configuration,DIRECTORY
from deployment.config import build_plan
p=argparse.ArgumentParser(description=__doc__);p.add_argument('action',choices=['plan','hosting','apply','readback','portal','cleanup']);p.add_argument('--abandon',action='store_true');args=p.parse_args()
if args.abandon and args.action!='cleanup':p.error('--abandon is only valid for cleanup')
if args.action=='plan':result=build_plan(prepare())
elif args.action=='hosting':result=hosting()
elif args.action=='apply':result=consumer_apply()
elif args.action=='cleanup':result=cleanup(abandon=args.abandon)
elif args.action=='portal':
 from deployment.consumer_acceptance import portal
 result=portal()
else:
 import subprocess,os
 from deployment.artifacts import ROOT
 from deployment.acceptance import PROFILE
 out=subprocess.run(['python3',str(ROOT/'deploy.py'),'verify','--config',str(DIRECTORY/'config.json')],check=True,capture_output=True,text=True,env={**os.environ,'AWS_PROFILE':PROFILE});result=json.loads(out.stdout)
print(json.dumps(result,indent=2))
