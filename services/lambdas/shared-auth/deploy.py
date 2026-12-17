#!/usr/bin/env python3
"""Shared Authentication configure/plan/build/apply/verify. No implicit deployment."""
import argparse
import json
from pathlib import Path
import sys
from deployment.config import ConfigurationError,build_plan,load
from deployment.artifacts import build,PRIVATE,ROOT
from deployment.aws import Aws
from deployment.release import apply,verify


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('action',choices=['configure','validate','plan','build','apply','verify','prepare-candidate'])
    p.add_argument('--config',type=Path)
    p.add_argument('--approved-development-pool')
    p.add_argument('--candidate-approval',type=Path)
    p.add_argument('--pool-id')
    p.add_argument('--output',type=Path)
    args=p.parse_args()
    try:
        if args.action=='build':
            result=build()
        else:
            if args.config is None:raise ConfigurationError('--config is required')
            if args.action=='configure':
                # Explicit example output, never inferred credentials or AWS defaults.
                with args.config.open('x')as f:f.write((ROOT/'project.example.json').read_text())
                result={'configuredExample':str(args.config),'next':'Fill in resource names and review plan'}
            else:
                config=load(args.config)
                if args.action=='prepare-candidate':
                    from deployment.candidate import proposal
                    if args.output is None:raise ConfigurationError('--output is required')
                    result=proposal(config,args.pool_id)
                    with args.output.open('x')as f:f.write(json.dumps(result,indent=2)+'\n')
                elif args.action=='validate':result={'configurationValid':True,'liveAcceptance':False}
                elif args.action=='plan':result=build_plan(config)
                elif args.action=='apply':result=apply(config,Aws(config),args.approved_development_pool,json.loads(args.candidate_approval.read_text())if args.candidate_approval else None)
                else:result=verify(config,Aws(config),json.loads((PRIVATE/'applied.json').read_text()))
        print(json.dumps(result,indent=2));return 0
    except (ConfigurationError,OSError,ValueError,RuntimeError)as e:
        print(str(e),file=sys.stderr);return 1


if __name__=='__main__':raise SystemExit(main())
