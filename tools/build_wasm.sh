#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
compiler=${WASM_CC:-clang}
linker=${WASM_LD:-wasm-ld}
object=$(mktemp)
trap 'rm -f "$object"' EXIT
"$compiler" --target=wasm32 -O3 -msimd128 -mbulk-memory -ffp-contract=off -fno-math-errno -ffreestanding -fno-builtin -c kernels/recurrence.c -o "$object"
"$linker" --no-entry --export=delta_step --export=encode --export=dequant --export=__heap_base --export-memory "$object" -o kernels/recurrence.wasm
