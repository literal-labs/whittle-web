// Emit Darwin libm's FP32 nonlinearities over the model's finite BF16 inputs.
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int main(void) {
    for(uint32_t i=0;i<65536;i++){
        uint32_t bits=i<<16;
        float x;
        memcpy(&x,&bits,4);
        float denom=1.0f+expf(-x);
        float pair[2]={x/denom,1.0f/denom};
        fwrite(pair,4,2,stdout);
    }
}
