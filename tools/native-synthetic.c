// Independent oracle for tg_cli's deterministic timing inputs. Decode timing
// deliberately takes exactly 128 steps even when an intermediate token is EOS.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include "whittle_engine.h"

static int32_t greedy(const float *logits, int vocab) {
    int32_t best = 0;
    for (int i = 1; i < vocab; i++) if (logits[i] > logits[best]) best = i;
    return best;
}

static int decode(whittle_session *session, int32_t first, float *logits, int vocab) {
    printf("[");
    for (int i = 0; i < 128; i++) {
        if (whittle_session_eval(session, &first, 1, logits)) return 1;
        first = greedy(logits, vocab);
        printf("%s%d", i ? "," : "", first);
    }
    printf("]");
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    whittle_engine_options opts;
    whittle_engine_options_init(&opts);
    opts.backend = 0;
    opts.n_threads = 4;
    char error[512];
    whittle_engine *model = whittle_engine_open_ex(argv[1], &opts, error, sizeof(error));
    if (!model) { fprintf(stderr, "%s\n", error); return 1; }
    const int vocab = whittle_engine_n_vocab(model);
    whittle_session *session = whittle_session_new_rollback(model, 4256, 0);
    float *logits = malloc((size_t)vocab * sizeof(*logits));
    if (!session || !logits) return 1;
    uint64_t state = UINT64_C(0x9e3779b97f4a7c16);
    int32_t ids[4096];
    printf("{\"inputs\":[");
    for (int i = 0; i < 4096; i++) {
        state = state * UINT64_C(6364136223846793005) + UINT64_C(1442695040888963407);
        ids[i] = (int32_t)((state >> 33) % 150000) + 1000;
        printf("%s%d", i ? "," : "", ids[i]);
    }
    printf("],\"tg128\":");
    if (decode(session, 1000, logits, vocab)) return 1;
    whittle_session_reset(session);
    int depths[] = {128,512,1024,4096}, start = 0;
    printf(",\"promptLast\":{");
    for (int i = 0; i < 4; i++) {
        int depth = depths[i];
        if (whittle_session_eval(session, ids + start, depth - start, logits)) return 1;
        printf("%s\"%d\":%d", i ? "," : "", depth, greedy(logits,vocab));
        start = depth;
    }
    printf("},\"depth4096\":");
    if (decode(session, greedy(logits,vocab), logits, vocab)) return 1;
    puts("}");
    free(logits);
    whittle_session_free(session);
    whittle_engine_free(model);
    return 0;
}
