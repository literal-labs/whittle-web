// Generate native floating-point reference data on Apple Silicon.
// mkdir -p results
// cc -O2 tools/native_math.c -o results/native-math
// results/native-math results/native-math.bin
// gzip -9nc results/native-math.bin > kernels/native-math.bin.gz
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef union { uint32_t bits; float value; } Word;
typedef struct { FILE *file; long start; uint32_t previous, count; } Stream;

static Stream begin(FILE *file) {
    Stream s = {.file=file, .start=ftell(file)};
    fwrite(&s.count,sizeof(s.count),1,file);
    return s;
}

static void difference(Stream *s, uint32_t key, float native, double precise, int protect_rounding) {
    Word a={.value=native}, b={.value=(float)precise};
    int halfway=0;
    if (protect_rounding && isfinite(b.value) && b.value>0.f) {
        Word adjacent={.bits=b.bits+(precise>b.value?1u:-1u)};
        double ulp=fabs((double)adjacent.value-b.value);
        halfway=fabs(precise-b.value)>=ulp*(0.5-1.0/4096.0);
    }
    if (a.bits==b.bits && !halfway) return;
    int diff=(int)(a.bits-b.bits);
    if (diff>1 || diff< -1) { fprintf(stderr,"Unexpected ULP distance at %u\n",key); exit(1); }
    uint64_t code=((uint64_t)(key-s->previous)<<2) | (a.bits&3u);
    while (code>=128) { fputc((code&127)|128,s->file); code>>=7; }
    fputc((int)code,s->file);
    s->previous=key;
    s->count++;
}

static void finish(Stream *s) {
    long end=ftell(s->file);
    fseek(s->file,s->start,SEEK_SET);
    fwrite(&s->count,sizeof(s->count),1,s->file);
    fseek(s->file,end,SEEK_SET);
}

int main(int argc,char **argv) {
    if (argc!=2) return 1;
    FILE *out=fopen(argv[1],"wb");
    if (!out) return 1;
    fwrite("WNM2",1,4,out);
    for (int log1=0;log1<=1;log1++) {
        Stream s=begin(out);
        for (unsigned neg=0;neg<=(log1?0:1);neg++) {
            Word first={.value=0x1p-26f},last={.value=log1?1.f:neg?104.f:89.f};
            for (uint32_t i=first.bits;i<=last.bits;i++) {
                Word x={.bits=i|(neg<<31)};
                if (log1) difference(&s,x.bits,log1pf(x.value),log1p((double)x.value),1);
                else difference(&s,x.bits,expf(x.value),exp((double)x.value),1);
            }
        }
        finish(&s);
    }
    float freq[32];
    volatile float theta=10000000.f;
    for (int i=0;i<32;i++) freq[i]=powf(theta,-i/32.f);
    fwrite(freq,sizeof(freq),1,out);
    Stream trig=begin(out);
    for (int pos=0;pos<8192;pos++) {
        float sine[32],cosine[32];
        for (int i=0;i<32;i++) __sincosf(pos*freq[i],sine+i,cosine+i);
        for (int i=0;i<64;i++) {
            float a=pos*freq[i%32];
            if (i<32) difference(&trig,pos*64+i,cosine[i],cos((double)a),0);
            else difference(&trig,pos*64+i,sine[i-32],sin((double)a),0);
        }
    }
    finish(&trig);
    return fclose(out)!=0;
}
