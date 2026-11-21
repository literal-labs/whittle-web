// Exact FP32 storage and one rounding per multiply-add, matching the JS decoder.
// Widen the product to preserve those boundaries when Wasm SIMD lacks strict fma.
static inline float madd(float a, float b, float c) {
    return (float)((double)a * b + c);
}

void delta_step(float *restrict state, const float *restrict q, const float *restrict k,
                const float *restrict v, float decay, float beta, float *restrict out) {
    float delta[128] = {0};
    for (int j = 0; j < 128; j++) out[j] = 0;
    for (int i = 0; i < 128; i++) {
        float *row = state + 128 * i;
        for (int j = 0; j < 128; j++) {
            row[j] *= decay;
            delta[j] = madd(k[i], row[j], delta[j]);
        }
    }
    for (int j = 0; j < 128; j++) delta[j] = (v[j] - delta[j]) * beta;
    for (int i = 0; i < 128; i++) {
        float *row = state + 128 * i;
        for (int j = 0; j < 128; j++) {
            row[j] = madd(k[i], delta[j], row[j]);
            out[j] = madd(q[i], row[j], out[j]);
        }
    }
}

typedef unsigned int u32;
typedef union { float value; u32 bits; } Word;
static inline float bf16(float x) {
    Word w = {.value = x};
    w.bits = (w.bits + 0x7fffu + ((w.bits >> 16) & 1u)) & 0xffff0000u;
    return w.value;
}
float encode(float *restrict rotated, const float *restrict signs, u32 *restrict planes,
             int width, float rotation) {
    float squares = 0;
    for (int base=0; base<width; base+=512) {
        float *r=rotated+base;
        for (int j=0;j<512;j++) r[j]=bf16(r[j])*signs[j];
        for (int stride=1;stride<512;stride*=2) {
            for (int j=0;j<512;j+=2*stride) {
                for (int k=j;k<j+stride;k++) {
                    float a=r[k],b=r[k+stride];
                    r[k]=a+b;r[k+stride]=a-b;
                }
            }
        }
        for (int j=0;j<512;j++) {
            r[j]=bf16(r[j]*rotation);
            squares+=r[j]*r[j];
        }
    }
    float scale=squares ? (6.0f*__builtin_sqrtf(squares/(float)width))/127.0f : 1.0f;
    for (int base=0;base<width;base+=32) {
        u32 bits[8]={0};
        for (int j=0;j<32;j++) {
            float v=rotated[base+j]/scale,mag=__builtin_nearbyintf(__builtin_fabsf(v));
            u32 q=(u32)(mag>127.0f?127.0f:mag),mask=1u<<j;
            if (v<0) bits[0]|=mask;
            for(int b=0;b<7;b++) if(q&(1u<<b)) bits[b+1]|=mask;
        }
        for(int b=0;b<8;b++) planes[base/4+b]=bits[b];
    }
    return scale;
}

void dequant(const int *restrict dots,const float *restrict weights,float *restrict out,
             int count,float scale) {
    for(int i=0;i<count;i++) out[i]=bf16(((float)dots[i]*scale)*weights[i]);
}
