// Reference distributions and draws from whittle-engine's own sampler, for check-sampler.mjs.
// Build with the engine's sources (tools/native-sampler.mjs does). Reads cases from stdin:
//   n temperature top_p top_k min_p presence_penalty repetition_penalty seed draws n_seen
//   <n logits> <n_seen token ids>
// and prints, per case, the processed distribution and `draws` tokens drawn with the seed.
#include "whittle_gen.c"

int main(void) {
    int n, top_k, draws, n_seen;
    float T, top_p, min_p, pp, rp;
    unsigned long long seed;
    while (scanf("%d %f %f %d %f %f %f %llu %d %d", &n, &T, &top_p, &top_k, &min_p, &pp, &rp, &seed, &draws,
                 &n_seen) == 10) {
        float *lg = malloc((size_t)n * sizeof *lg);
        for (int i = 0; i < n; i++)
            if (scanf("%f", &lg[i]) != 1) return 1;
        tg_seen seen = {0};
        seen.bits = calloc((size_t)n / 32 + 1, 4);
        for (int i = 0; i < n_seen; i++) {
            int id;
            if (scanf("%d", &id) != 1) return 1;
            seen_add(&seen, id);
        }
        whittle_sampler smp = {0};
        smp.temperature = T;
        smp.top_p = top_p;
        smp.top_k = top_k;
        smp.min_p = min_p;
        smp.presence_penalty = pp;
        smp.repetition_penalty = rp;
        static tg_dist d;
        make_dist(lg, n, NULL, &smp, &seen, &d);
        printf("{\"ids\":[");
        for (int i = 0; i < d.n; i++) printf("%s%d", i ? "," : "", d.id[i]);
        printf("],\"p\":[");
        for (int i = 0; i < d.n; i++) printf("%s%.9g", i ? "," : "", d.p[i]);
        printf("],\"draws\":[");
        uint64_t rng = seed ? seed : 0x5eedULL;
        for (int i = 0; i < draws; i++) printf("%s%d", i ? "," : "", dist_draw(&d, &rng));
        printf("]}\n");
        free(lg);
        free(seen.bits);
        free(seen.list);
    }
    return 0;
}
