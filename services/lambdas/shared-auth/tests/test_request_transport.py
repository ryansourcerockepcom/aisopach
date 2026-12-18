"""Regression: macOS CLI parsing consumed stdin before decoding cli-input-json."""
from pathlib import Path
import json,sys,tempfile,unittest
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from deployment import request_transport as transport
PROGRAM="""import json,sys,stat,os
p=sys.argv[-1].removeprefix('file://')
for _ in range(2):
 with open(p)as f: assert json.load(f)=={'value':'synthetic-test-value'}
print('{"ok":true}')
"""
class RequestTransportTests(unittest.TestCase):
 def test_regular_cli_json_can_be_read_repeatedly_without_consumed_stdin(self):
  with tempfile.TemporaryDirectory()as directory,patch.object(transport,'PRIVATE',Path(directory)):
   result=transport.request([sys.executable,'-c',PROGRAM],{'value':'synthetic-test-value'})
   self.assertEqual(result.returncode,0,result.stderr);self.assertEqual(json.loads(result.stdout),{'ok':True});self.assertEqual(list(Path(directory).iterdir()),[])
 def test_sensitive_cli_input_stays_in_a_fifo_and_survives_repeated_parameter_reads(self):
  with tempfile.TemporaryDirectory()as directory,patch.object(transport,'PRIVATE',Path(directory)):
   program=PROGRAM.replace("for _ in range(2):","assert stat.S_ISFIFO(os.stat(p).st_mode)\nfor _ in range(2):")
   result=transport.request([sys.executable,'-c',program],{'value':'synthetic-test-value'},sensitive=True)
   self.assertEqual(result.returncode,0,result.stderr);self.assertEqual(json.loads(result.stdout),{'ok':True});self.assertEqual(list(Path(directory).iterdir()),[])
