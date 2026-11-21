// Build against the local Dovetail-capable whittle-engine CPU implementation.
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include "whittle_engine.h"

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    char error[512];
    whittle_engine_options opts;
    whittle_engine_options_init(&opts);
    opts.backend = 0;
    whittle_engine *m = whittle_engine_open_ex(argv[1], &opts, error, sizeof(error));
    if (!m) { fprintf(stderr, "%s\n", error); return 1; }
    int32_t ids[8192];
    int n = whittle_engine_tokenize(m, argv[2], 0, ids, 8192);
    if (n < 1) return 1;
    putchar('[');
    for (int i = 0; i < n; i++) printf("%s%d", i ? "," : "", ids[i]);
    puts("]");
    whittle_engine_free(m);
    return 0;
}
