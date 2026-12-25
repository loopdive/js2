# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.046ms | 0.051ms | 0.122ms | js |
| string/concat-long | 0.004ms | 0.005ms | 0.016ms | js |
| string/indexOf | 0.014ms | 0.014ms | 0.034ms | js |
| string/includes | 0.014ms | 0.014ms | 0.034ms | js |
| string/split | 0.310ms | 1.54ms | 1.82ms | js |
| string/replace | 0.072ms | 0.091ms | 0.091ms | js |
| string/case-convert | 0.051ms | 0.076ms | 0.315ms | js |
| string/substring | 0.137ms | 0.157ms | 0.192ms | js |
| string/trim | 0.248ms | 0.235ms | 0.575ms | gc-native |
| string/startsWith-endsWith | 0.381ms | 0.230ms | 0.168ms | linear-memory |
| array/push-pop | 1.27ms | 0.425ms | 0.353ms | linear-memory |
| array/sort-i32 | 0.487ms | 0.552ms | 0.538ms | js |
| array/map-filter | 0.122ms | 0.079ms | 0.075ms | linear-memory |
| array/reduce | 1.92ms | 0.432ms | 0.264ms | linear-memory |
| array/indexOf | 4.35ms | 5.06ms | 4.87ms | js |
| array/slice | 0.048ms | 0.045ms | 0.008ms | linear-memory |
| array/reverse | 5.49ms | 3.03ms | 3.90ms | gc-native |
| array/forEach | 0.054ms | 0.020ms | 0.029ms | gc-native |
| array/find | 0.232ms | 0.385ms | 0.332ms | js |
| dom/create-elements | 0.071ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.122ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.071ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.061ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.340ms | 1.12ms | 1.53ms | js |
| mixed/text-search | 0.371ms | 0.642ms | 0.534ms | js |
| mixed/fibonacci | 0.116ms | 0.168ms | 0.166ms | js |
| mixed/matrix-multiply | 0.167ms | 0.075ms | 0.070ms | linear-memory |
| mixed/sieve | 1.48ms | 0.730ms | 0.489ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 4.64 | 5.06 | 12.20 |
| string/concat-long | 1000 | 4.03 | 4.77 | 16.28 |
| string/indexOf | 1000 | 13.73 | 14.29 | 33.63 |
| string/includes | 1000 | 13.76 | 14.43 | 33.52 |
| string/split | 10000 | 30.97 | 153.88 | 181.61 |
| string/replace | 1000 | 71.89 | 91.50 | 90.95 |
| string/case-convert | 2000 | 25.29 | 38.09 | 157.45 |
| string/substring | 10000 | 13.68 | 15.68 | 19.21 |
| string/trim | 10000 | 24.84 | 23.53 | 57.53 |
| string/startsWith-endsWith | 20000 | 19.06 | 11.51 | 8.41 |
| array/map-filter | 30000 | 4.08 | 2.65 | 2.50 |
| array/indexOf | 1000 | 4345.66 | 5055.62 | 4865.49 |
| dom/create-elements | 2000 | 35.60 | — | — |
| dom/set-attributes | 6000 | 20.38 | — | — |
| dom/read-attributes | 3000 | 23.81 | — | — |
| dom/modify-text | 2000 | 30.40 | — | — |
| mixed/csv-parse | 11000 | 30.86 | 101.51 | 138.76 |
| mixed/text-search | 40000 | 9.27 | 16.05 | 13.34 |
| mixed/fibonacci | 10000 | 11.61 | 16.85 | 16.63 |
| mixed/matrix-multiply | 125000 | 1.33 | 0.60 | 0.56 |
| mixed/sieve | 200000 | 7.41 | 3.65 | 2.45 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.09x slower | 2.63x slower |
| string/concat-long | 1.19x slower | 4.04x slower |
| string/indexOf | 1.04x slower | 2.45x slower |
| string/includes | 1.05x slower | 2.44x slower |
| string/split | 4.97x slower | 5.86x slower |
| string/replace | 1.27x slower | 1.27x slower |
| string/case-convert | 1.51x slower | 6.23x slower |
| string/substring | 1.15x slower | 1.40x slower |
| string/trim | 1.06x faster | 2.32x slower |
| string/startsWith-endsWith | 1.66x faster | 2.27x faster |
| array/push-pop | 2.99x faster | 3.59x faster |
| array/sort-i32 | 1.13x slower | 1.10x slower |
| array/map-filter | 1.54x faster | 1.63x faster |
| array/reduce | 4.44x faster | 7.28x faster |
| array/indexOf | 1.16x slower | 1.12x slower |
| array/slice | 1.07x faster | 5.79x faster |
| array/reverse | 1.81x faster | 1.41x faster |
| array/forEach | 2.79x faster | 1.91x faster |
| array/find | 1.66x slower | 1.44x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 3.29x slower | 4.50x slower |
| mixed/text-search | 1.73x slower | 1.44x slower |
| mixed/fibonacci | 1.45x slower | 1.43x slower |
| mixed/matrix-multiply | 2.21x faster | 2.39x faster |
| mixed/sieve | 2.03x faster | 3.03x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 27.5KB | 39.8KB |
| string/concat-long | 737B | 10.7KB |
| string/indexOf | 453B | 11.4KB |
| string/includes | 461B | 11.4KB |
| string/split | 45.7KB | 66.1KB |
| string/replace | 46.3KB | 67.0KB |
| string/case-convert | 48.3KB | 68.7KB |
| string/substring | 836B | 10.1KB |
| string/trim | 36.8KB | 52.2KB |
| string/startsWith-endsWith | 38.2KB | 53.8KB |
| array/push-pop | 147B | 639B |
| array/sort-i32 | 616B | 1.2KB |
| array/map-filter | 599B | 1.2KB |
| array/reduce | 134B | 617B |
| array/indexOf | 204B | 689B |
| array/slice | 193B | 1.0KB |
| array/reverse | 191B | 771B |
| array/forEach | 134B | 617B |
| array/find | 33.9KB | 48.3KB |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 55.9KB | 79.2KB |
| mixed/text-search | 47.4KB | 68.9KB |
| mixed/fibonacci | 411B | 411B |
| mixed/matrix-multiply | 924B | 2.0KB |
| mixed/sieve | 413B | 1.5KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 623.5ms | 2048.8ms | 429.5ms | 2014.0ms |
| string/concat-long | 173.2ms | 572.5ms | 159.7ms | 675.5ms |
| string/indexOf | 152.7ms | 561.0ms | 164.5ms | 702.4ms |
| string/includes | 143.7ms | 544.5ms | 142.7ms | 719.6ms |
| string/split | 478.5ms | 2178.9ms | 430.2ms | 2349.0ms |
| string/replace | 379.1ms | 2186.1ms | 382.0ms | 2338.0ms |
| string/case-convert | 275.8ms | 2159.4ms | 284.6ms | 2379.6ms |
| string/substring | 150.6ms | 529.7ms | 153.1ms | 638.2ms |
| string/trim | 258.8ms | 2052.4ms | 304.9ms | 2142.6ms |
| string/startsWith-endsWith | 291.5ms | 1903.4ms | 308.0ms | 2246.8ms |
| array/push-pop | 34.79ms | 338.5ms | 33.03ms | 470.6ms |
| array/sort-i32 | 60.58ms | 441.3ms | 41.93ms | 546.6ms |
| array/map-filter | 51.22ms | 467.6ms | 46.40ms | 539.5ms |
| array/reduce | 35.37ms | 362.9ms | 41.53ms | 503.9ms |
| array/indexOf | 46.83ms | 355.1ms | 44.92ms | 549.5ms |
| array/slice | 43.36ms | 410.7ms | 41.43ms | 510.8ms |
| array/reverse | 34.03ms | 373.8ms | 32.89ms | 500.8ms |
| array/forEach | 38.92ms | 381.1ms | 44.12ms | 479.0ms |
| array/find | 325.0ms | 1847.9ms | 358.9ms | 2102.0ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 509.2ms | 2358.4ms | 584.5ms | 2473.2ms |
| mixed/text-search | 393.5ms | 2195.2ms | 472.4ms | 2362.6ms |
| mixed/fibonacci | 41.64ms | 468.4ms | 34.54ms | 439.2ms |
| mixed/matrix-multiply | 68.10ms | 482.3ms | 61.00ms | 583.7ms |
| mixed/sieve | 42.74ms | 488.4ms | 50.53ms | 568.5ms |
