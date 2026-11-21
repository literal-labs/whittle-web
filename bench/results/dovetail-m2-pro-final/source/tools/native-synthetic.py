"""Capture native synthetic prompt and decode IDs without browser inference or timing."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
for flag in ('engine','model','out'):
    parser.add_argument('--'+flag, type=Path, required=True)
args = parser.parse_args()
engine = args.engine.resolve()
with tempfile.TemporaryDirectory() as tmp:
    binary = Path(tmp)/'native-synthetic'
    source = Path(__file__).with_suffix('.c')
    subprocess.run(['cc','-O2','-std=c11','-DWHITTLE_NO_METAL','-I',engine,source,
                    engine/'whittle_engine.c',engine/'whittle_bpe.c','-o',binary], check=True)
    data = json.loads(subprocess.check_output([binary,args.model]))
    with args.model.open('rb') as f:
        data['checkpointSha256'] = hashlib.file_digest(f,'sha256').hexdigest()
    data['engineRevision'] = subprocess.check_output(['git','-C',engine,'rev-parse','HEAD'],text=True).strip()
    data['sourceSha256'] = hashlib.sha256(source.read_bytes()).hexdigest()
    data['threads'] = 4
    args.out.parent.mkdir(parents=True, exist_ok=True)
    temp = args.out.with_suffix(args.out.suffix+'.tmp')
    temp.write_text(json.dumps(data)+'\n')
    temp.replace(args.out)
