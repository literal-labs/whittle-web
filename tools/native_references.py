"""Build native prompt-ID and greedy-output fixtures with whittle-engine."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from whittle_paths import default_model

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--engine', type=Path, required=True, help='Path to a whittle-engine checkout')
parser.add_argument('--model', type=Path, default=default_model(), help='Default: $WHITTLE_MODELS/whittle-9b-WTG2_0.whittlebin')
parser.add_argument('--inputs-only', action='store_true')
parser.add_argument('--job', action='append', help='Capture only the named workload, repeatable')
parser.add_argument('--cli', type=Path, help='A tg_cli built from the specified engine revision')
parser.add_argument('--bundle', type=Path, help='Write an independent checkpoint reference bundle instead of the dense fixtures')
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
fixtures = root/'bench/fixtures'
engine = args.engine.resolve()
env = dict(os.environ, WHITTLE_DELTANET_SNAP_CAP='0')
with args.model.open('rb') as f:
    model_hash = hashlib.file_digest(f, 'sha256').hexdigest()
cli = (args.cli or engine/'tg_cli').resolve()
with cli.open('rb') as f:
    cli_hash = hashlib.file_digest(f, 'sha256').hexdigest()
revision = subprocess.check_output(['git','-C',engine,'rev-parse','HEAD'], text=True).strip()
bundle = json.loads(args.bundle.read_text()) if args.bundle and args.bundle.exists() else {}
if args.bundle:
    for key, value in [('modelSha256',model_hash),('nativeRevision',revision),('cliSha256',cli_hash)]:
        if key in bundle and bundle[key] != value:
            raise ValueError('Reference bundle belongs to a different model or engine: '+key)
        bundle[key] = value
    bundle.setdefault('cases',{})

with TemporaryDirectory() as tmp:
    helper = Path(tmp)/'native-inputs'
    subprocess.run(['cc','-O2','-DWHITTLE_NO_METAL','-I',engine,root/'tools/native_inputs.c',
                    engine/'whittle_engine.c',engine/'whittle_bpe.c','-o',helper], check=True)
    cases = [j for j in json.loads((fixtures/'ios.json').read_text())['jobs'] if 'prompt' in j]
    cases.append(dict(name='counting', kind='regression', context=1024, limit=16, thinking=False,
                      prompt='Count from one to twenty in words, separated by commas.'))
    if args.job:
        cases = [job for job in cases if job['name'] in args.job]
        if {j['name'] for j in cases} != set(args.job):
            raise ValueError('Unknown workload in --job')
    for job in sorted(cases,key=lambda j: (j['kind']!='parity','long' in j['name'],j['name'])):
        path = fixtures/(job['name']+'.json')
        text = '<|im_start|>user\n'+job['prompt']+'<|im_end|>\n<|im_start|>assistant\n'
        text += '<think>\n' if job['thinking'] else '<think>\n\n</think>\n\n'
        ids = json.loads(subprocess.check_output([helper,args.model,text],env=env))
        data = dict(modelSha256=model_hash,nativeRevision=revision,cliSha256=cli_hash,inputIds=ids)
        old = bundle['cases'].get(job['name'],{}) if args.bundle else json.loads(path.read_text()) if path.exists() else {}
        if all(old.get(k)==v for k,v in data.items()) and 'outputIds' in old:
            continue
        if not args.bundle: path.write_text(json.dumps(data)+'\n')
        if not args.inputs_only:
            cmd=[cli,args.model,'-p',job['prompt'],'--chat','-n',str(job['limit']),
                 '--ctx',str(job['context']),'--threads','4','--mtp','0','--seed','1','--greedy-ids']
            if not job['thinking']: cmd.append('--no-think')
            data['outputIds'] = json.loads(subprocess.check_output(cmd,env=env))['tokens']
            if not args.bundle: path.write_text(json.dumps(data)+'\n')
        if args.bundle:
            bundle['cases'][job['name']] = data
            temp = args.bundle.with_suffix('.tmp')
            temp.write_text(json.dumps(bundle)+'\n')
            temp.replace(args.bundle)
        print(job['name'],len(ids),len(data.get('outputIds',[])),flush=True)
