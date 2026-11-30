"""Capture native projection inputs/outputs for independent arithmetic diagnosis."""
import argparse
import json
import struct
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from whittle_paths import default_model

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('out',type=Path)
p.add_argument('--job',help='Archived text case for a teacher-forced prefix')
p.add_argument('--continuation',type=int,default=0,help='Number of native output IDs to append')
p.add_argument('--browser-trace',type=Path,help='Emit compact Chrome trace input beside the raw capture')
p.add_argument('--layer',type=int,default=-1,help='Keep only this block in the trace')
p.add_argument('--hashes',action='store_true',help='Record a 32-bit FNV-1a fingerprint of each float vector')
p.add_argument('--ids',default='248045,846,198,7985')
p.add_argument('--model',type=Path,default=default_model(),help='Default: $WHITTLE_MODELS/whittle-9b-WTG2_0.whittlebin')
p.add_argument('--engine',type=Path,required=True,help='Path to a whittle-engine checkout')
a=p.parse_args()
prompt_length=len(a.ids.split(','))
if a.job:
    fixture=json.loads((Path(__file__).resolve().parents[1]/'bench/fixtures'/(a.job+'.json')).read_text())
    prompt_length=len(fixture['inputIds'])
    a.ids=','.join(map(str,fixture['inputIds']+fixture['outputIds'][:a.continuation]))
if a.browser_trace:
    a.hashes=True
with TemporaryDirectory() as tmp:
    tmp=Path(tmp)
    source=(a.engine/'whittle_engine.c').read_text()
    start=source.index('static int qwen_deltanet_step(')
    end=source.index('    s->pos = pos + 1;',source.index('static int qwen_session_step(',start))
    chunk=source[start:end].replace('const bb_block *b = &eng->blocks[layer];',
        'const bb_block *b = &eng->blocks[layer]; diag_layer=layer;diag_pos=pos;')
    def wrap(m):
        field,x,y=m.group(1,2,3)
        return f'diag("{field}.in",{x},b->{field}.in_f);\n'+m[0]+f'\n    diag("{field}.out",{y},b->{field}.out_f);'
    chunk,count=re.subn(r'mbok_gemv_fast\(eng, &b->(\w+), (\w+), (\w+), [^;]+;',wrap,chunk)
    assert count==10,count
    chunk=chunk.replace('rms_norm(x, b->attn_norm, d, eps, h);',
        'diag("residual.in",x,d); rms_norm(x, b->attn_norm, d, eps, h);')
    chunk=chunk.replace('/* shift the history one column', 'diag("conv.out",conv,conv_dim);\n    /* shift the history one column')
    chunk=chunk.replace('    /* gated RMSNorm over head_v_dim', '    diag("core.raw",core,value_dim);\n    /* gated RMSNorm over head_v_dim')
    chunk=chunk.replace('    /* delta-rule recurrence', '    diag("query.norm",q,n_v*dk); diag("key.norm",k,n_v*dk);\n    /* delta-rule recurrence')
    chunk=chunk.replace('    /* split q/k from conv', '    diag("beta",beta,n_v); diag("logDecay",gg,n_v);\n    /* split q/k from conv')
    chunk=chunk.replace('rope_one_partial(krow, pos, n_kv, hd, rot, c->rope_theta);',
        'rope_one_partial(krow, pos, n_kv, hd, rot, c->rope_theta); diag("query.rope",query,attn_dim);diag("key.rope",krow,kv_dim);')
    chunk=chunk.replace('                float sum = 0.0f;','                diag_head("scores",hh,s->probs,pos+1);\n                float sum = 0.0f;')
    chunk=chunk.replace('                float *ct = ctx +','                diag_head("exps",hh,s->probs,pos+1);\n                float *ct = ctx +')
    helper='''
static int diag_layer,diag_pos;
static void diag(const char *name,const float *data,int n){
    static FILE *out;
    if(TRACE_LAYER>=0 && diag_layer!=TRACE_LAYER)return;
    if(!out) out=fopen(getenv("WHITTLE_TRACE"),"wb");
    fprintf(out,"%d %d %s %d\\n",diag_pos,diag_layer,name,n);
    fwrite(data,4,n,out);
}
'''
    helper=helper.replace('TRACE_LAYER',str(a.layer))+'''
static void diag_head(const char *name,int head,const float *data,int n){
    char key[80];snprintf(key,sizeof(key),"%s.%d",name,head);diag(key,data,n);
}
'''
    if a.hashes:
        helper=helper.replace('    fprintf(out,', '''    unsigned hash=2166136261u;
    for(int i=0;i<n;i++){ unsigned bits; memcpy(&bits,data+i,4); hash=(hash^bits)*16777619u; }
    n=1;
    fprintf(out,''').replace('fwrite(data,4,n,out);','fwrite(&hash,4,1,out);')
    (tmp/'trace.c').write_text(source[:start]+helper+chunk+source[end:])
    cli=tmp/'tg_trace'
    subprocess.run(['cc','-O2','-std=c11','-DWHITTLE_NO_METAL','-I',a.engine,
        a.engine/'tg_cli.c',a.engine/'whittle_gen.c',tmp/'trace.c',a.engine/'whittle_bpe.c','-o',cli],check=True)
    subprocess.run([cli,a.model,'--ids',a.ids,'--ctx',str(max(64,len(a.ids.split(','))+1)),'--threads','4','-n','1','--greedy-ids'],
        env=dict(os.environ,WHITTLE_TRACE=str(a.out.resolve()),WHITTLE_DELTANET_SNAP_CAP='0'),check=True)

if a.browser_trace:
    vectors={}
    with a.out.open('rb') as f:
        while header:=f.readline():
            pos,layer,name,count=header.decode().split()
            assert count=='1'
            vectors[(int(pos),int(layer),name)]=struct.unpack('<I',f.read(4))[0]
    ids=list(map(int,a.ids.split(',')))
    expected=[]
    for pos in range(len(ids)):
        row={}
        for layer in range(32):
            linear=(pos,layer,'la_in_qkv.in') in vectors
            out='la_out' if linear else 'attn_output'
            keys={'norm':('la_in_qkv' if linear else 'attn_q')+'.in','ctx':out+'.in',
                  'attention':out+'.out','ffnorm':'ffn_gate.in'}
            for key,source in keys.items():
                if (pos,layer,source) in vectors:
                    row[f'blk.{layer}.{key}']=vectors[(pos,layer,source)]
            if (pos,layer+1,'residual.in') in vectors:
                row[f'blk.{layer}.x']=vectors[(pos,layer+1,'residual.in')]
        expected.append(row)
    a.browser_trace.write_text(json.dumps(dict(ids=ids,promptLength=prompt_length,expected=expected)))
