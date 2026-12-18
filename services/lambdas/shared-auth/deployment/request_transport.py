"""Accounting's verified macOS CLI transports: private JSON or memory-only FIFO."""
import errno,json,os,subprocess,tempfile,time,uuid
from pathlib import Path
from .config import require
PRIVATE=Path(__file__).resolve().parents[1]/'.deployment'/'requests'
def environment():return {**os.environ,'AWS_PAGER':'','AWS_IGNORE_CONFIGURED_ENDPOINT_URLS':'true'}


def request(command,data,sensitive=False):
    PRIVATE.mkdir(parents=True,exist_ok=True,mode=0o700)
    if sensitive:return pipe_request(command,data)
    fd,path=tempfile.mkstemp(dir=PRIVATE,suffix='.json')
    try:
        with os.fdopen(fd,'w')as stream:json.dump(data,stream)
        return subprocess.run(command+['--cli-input-json','file://'+path],text=True,capture_output=True,timeout=120,env=environment())
    finally:Path(path).unlink(missing_ok=True)


def pipe_request(command,data):
    # Seed: Accounting/deployment/provider_credentials.py pipe_request. macOS CLI
    # reads parameter sources more than once; stdin cannot provide repeated JSON.
    payload=json.dumps(data,separators=(',',':')).encode()
    require(len(payload)<=4096,'Memory-only credential request exceeds the atomic pipe bound')
    path=PRIVATE/('request-'+uuid.uuid4().hex+'.fifo');os.mkfifo(path,0o600);process=None
    try:
        process=subprocess.Popen(command+['--cli-input-json','file://'+str(path)],text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=environment())
        deadline=time.monotonic()+90;reads=0
        while process.poll()is None:
            try:fd=os.open(path,os.O_WRONLY|os.O_NONBLOCK)
            except OSError as error:
                if error.errno!=errno.ENXIO:raise
                require(time.monotonic()<deadline,'CLI credential pipe timed out');time.sleep(0.05);continue
            replacement=PRIVATE/('request-'+uuid.uuid4().hex+'.fifo')
            try:
                require(reads<8,'Unexpected repeated CLI credential parsing')
                os.mkfifo(replacement,0o600);os.replace(replacement,path)
                require(os.write(fd,payload)==len(payload),'Credential pipe write incomplete');reads+=1
            finally:os.close(fd);replacement.unlink(missing_ok=True)
        out,err=process.communicate(timeout=60)
        return subprocess.CompletedProcess(command,process.returncode,out,err)
    finally:
        if process and process.poll()is None:process.kill();process.communicate()
        path.unlink(missing_ok=True)
