"""Extract UTF-8 prompt bytes and job settings from the WhittleBench iOS export."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZipFile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('archive', type=Path)
parser.add_argument('--output', type=Path, default=Path('bench/fixtures/ios.json'))
args = parser.parse_args()

with ZipFile(args.archive) as archive:
    root, = [n.removesuffix('ios_bench.json') for n in archive.namelist()
             if n.endswith('/ios_bench.json') and not n.startswith('__MACOSX')]
    reference = json.loads(archive.read(root + 'ios_bench.json'))
    jobs = []
    for filename in sorted(archive.namelist()):
        if not filename.startswith(root + 'jobs/') or not filename.endswith('.args'):
            continue
        label = Path(filename).stem.split('_', 1)[1]
        generation = label.startswith('gen_mtp0_')
        parity = label.startswith('parity_') and label.endswith('_mtp0')
        synthetic = label in ('tg128', 'pp512', 'ttft128', 'ttft512', 'ttft1024', 'ttft4096', 'depth4096')
        if not (generation or parity or synthetic):
            continue
        raw = archive.read(filename)
        argv = raw.decode().removesuffix('\n').split('\0')
        def opt(flag):
            return argv[argv.index(flag) + 1]
        job = dict(name=label, source=filename.removeprefix(root), argsSha256=hashlib.sha256(raw).hexdigest(),
                   context=int(opt('--ctx')))
        if synthetic:
            job.update(kind='synthetic', timing=opt('--time'), seed=1)
        else:
            job.update(kind='parity' if parity else 'generation', prompt=opt('-p'),
                       thinking='--no-think' not in argv, limit=int(opt('-n')), seed=1, temperature=0, mtp=0)
        if generation:
            stem = filename.removesuffix('.args')
            body = archive.read(stem + '.out').removesuffix(b'\n')
            stats = archive.read(stem + '.err').decode()
            job['archiveTextSha256'] = hashlib.sha256(body).hexdigest()
            job['archiveGeneratedCount'] = int(re.search(r'(\d+) generated', stats)[1])
        if parity:
            refkey = label.removeprefix('parity_')
            job['archiveOutputIds'] = reference['parity']['generations'][refkey]['tokens']
        jobs.append(job)

result = dict(archive=args.archive.name, archiveSha256=hashlib.sha256(args.archive.read_bytes()).hexdigest(),
              nativeRevision=reference['engine'], device=reference['phone']['device'],
              checkpoint=reference['model'], jobs=jobs,
              nativeMeasurements=dict(phone=reference['phone'],synthetic=reference['bench'],
                                      generation=reference['gen']['mtp0'],drafting={k:reference['gen'][k] for k in ('mtp1','mtp2')}))
assert len(jobs) == 14
args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n')
