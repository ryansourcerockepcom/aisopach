"""Accounting's native build and deterministic packaging, with module-local paths."""
from pathlib import Path
import base64
import hashlib
import json
import os
import struct
import subprocess
import zipfile
from .config import require
ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / '.deployment'
BINARIES = ('auth-api','auth-triggers','origin-authorizer')


def run(command, *, cwd=ROOT, env=None):
    result = subprocess.run(command,cwd=cwd,env=env,text=True,capture_output=True)
    require(result.returncode==0, f'Local command failed: {command[0]}: {result.stderr[-4000:]}')
    return result.stdout.strip()


def sha(data): return hashlib.sha256(data).hexdigest()


def source_digest():
    entries=[]
    for folder in ('runtime','ui','deployment','contracts','fixtures'):
        for path in sorted((ROOT/folder).rglob('*')):
            if path.is_file() and not any(p in ('target','node_modules','dist','__pycache__')for p in path.relative_to(ROOT).parts):
                entries.append((str(path.relative_to(ROOT)),sha(path.read_bytes())))
    for name in ('build-toolchain.json','deploy.py'):
        entries.append((name,sha((ROOT/name).read_bytes())))
    return sha(json.dumps(entries,separators=(',',':')).encode())


def elf(data):
    return len(data)>20 and data[:6]==b'\x7fELF\x02\x01' and struct.unpack('<H',data[18:20])[0]==183


def build():
    expected_source=source_digest()
    pin=json.loads((ROOT/'build-toolchain.json').read_text())
    toolchain=pin['rustupToolchain']
    compiler=run(['rustup','run',toolchain,'rustc','--version'])
    require(compiler==pin['rustc'],'Installed Rust toolchain differs from build-toolchain.json; no automatic upgrade/substitution')
    require(pin['target'] in run(['rustup','target','list','--installed','--toolchain',toolchain]).splitlines(),
            'Required ARM64 target is missing; no automatic toolchain installation')
    require(run(['cargo','lambda','--version']).startswith(pin['cargoLambda']), 'cargo-lambda version differs')
    for binary in BINARIES:
        require(len((ROOT/'runtime/src/bin'/f'{binary}.rs').read_text().splitlines())<=100,'Rust Lambda handler exceeds 100 lines')
    env=os.environ.copy()
    env['RUSTC']=run(['rustup','which','--toolchain',toolchain,'rustc'])
    env['RUSTDOC']=run(['rustup','which','--toolchain',toolchain,'rustdoc'])
    run(['cargo','lambda','build','--manifest-path','runtime/Cargo.toml','--release','--arm64','--locked','--features','lambda'],env=env)
    run(['npm','ci','--ignore-scripts','--no-audit','--no-fund'],cwd=ROOT/'ui')
    run(['npm','run','build'],cwd=ROOT/'ui')
    PRIVATE.mkdir(exist_ok=True,mode=0o700)
    binaries={}
    for name in BINARIES:
        data=(ROOT/'runtime/target/lambda'/name/'bootstrap').read_bytes()
        require(elf(data),f'{name} is not a Linux ARM64 ELF64 bootstrap')
        binaries[name]=sha(data)
    require(source_digest()==expected_source,'Module source changed during build; rebuild before accepting these artifacts')
    result={'sourceSha256':expected_source,'binaries':binaries,'rustc':compiler,'target':pin['target']}
    (PRIVATE/'build.json').write_text(json.dumps(result,indent=2)+'\n')
    return result


def verify_build():
    result=json.loads((PRIVATE/'build.json').read_text())
    require(result['sourceSha256']==source_digest(),'Module source changed after build; rebuild before applying')
    for name,digest in result['binaries'].items():
        data=(ROOT/'runtime/target/lambda'/name/'bootstrap').read_bytes()
        require(elf(data) and sha(data)==digest,'Built Lambda artifact differs')
    require(set(result['binaries'])==set(BINARIES),'Incomplete Lambda build')
    return result


def package(name,config,jwks):
    require(name in BINARIES,'Unknown Lambda binary')
    binary=(ROOT/'runtime/target/lambda'/name/'bootstrap').read_bytes()
    require(elf(binary),'Expected a native ARM64 bootstrap')
    entries=[('bootstrap',binary,True),('config/auth.json',json.dumps(config,sort_keys=True).encode(),False),
             ('config/jwks.json',json.dumps(jwks,sort_keys=True).encode(),False)]
    output=PRIVATE/(name+'.zip')
    with zipfile.ZipFile(output,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9)as archive:
        for name,data,executable in sorted(entries):
            info=zipfile.ZipInfo(name,(2026,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED
            info.external_attr=(0o100755 if executable else 0o100644)<<16
            archive.writestr(info,data)
    output.chmod(0o600)
    return output,base64.b64encode(hashlib.sha256(output.read_bytes()).digest()).decode()
