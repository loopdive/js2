# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.032ms | 0.039ms | 0.112ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.014ms | js |
| string/indexOf | 0.012ms | 0.013ms | 0.040ms | js |
| string/includes | 0.012ms | 0.013ms | 0.030ms | js |
| string/split | 0.278ms | 1.20ms | 1.58ms | js |
| string/replace | 0.066ms | 0.081ms | 0.075ms | js |
| string/case-convert | 0.041ms | 0.077ms | 0.075ms | js |
| string/substring | 0.081ms | 0.147ms | 0.181ms | js |
| string/trim | 0.115ms | 0.223ms | 0.250ms | js |
| string/startsWith-endsWith | 0.387ms | 0.221ms | 0.174ms | linear-memory |
| array/push-pop | 1.11ms | 0.369ms | 0.371ms | gc-native |
| array/sort-i32 | 0.485ms | 0.642ms | 0.561ms | js |
| array/map-filter | 0.100ms | 0.070ms | 0.065ms | linear-memory |
| array/reduce | 1.67ms | 0.374ms | 0.251ms | linear-memory |
| array/indexOf | 4.21ms | 4.85ms | 4.61ms | js |
| array/slice | 0.020ms | 0.033ms | 0.007ms | linear-memory |
| array/reverse | 5.32ms | 2.94ms | 3.88ms | gc-native |
| array/forEach | 0.045ms | 0.017ms | 0.026ms | gc-native |
| array/find | 0.226ms | 0.361ms | 0.303ms | js |
| dom/create-elements | 0.044ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.095ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.049ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.035ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.320ms | 1.01ms | 1.39ms | js |
| mixed/text-search | 0.336ms | 0.590ms | 0.460ms | js |
| mixed/fibonacci | 0.107ms | 0.155ms | 0.154ms | js |
| mixed/matrix-multiply | 0.147ms | 0.070ms | 0.064ms | linear-memory |
| mixed/sieve | 1.28ms | 0.599ms | 0.460ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 3.21 | 3.85 | 11.19 |
| string/concat-long | 1000 | 2.75 | 3.05 | 13.69 |
| string/indexOf | 1000 | 12.17 | 12.71 | 39.61 |
| string/includes | 1000 | 12.24 | 12.73 | 29.56 |
| string/split | 10000 | 27.80 | 120.27 | 157.71 |
| string/replace | 1000 | 66.32 | 80.57 | 75.04 |
| string/case-convert | 2000 | 20.66 | 38.37 | 37.75 |
| string/substring | 10000 | 8.07 | 14.74 | 18.10 |
| string/trim | 10000 | 11.51 | 22.29 | 25.00 |
| string/startsWith-endsWith | 20000 | 19.37 | 11.04 | 8.69 |
| array/map-filter | 30000 | 3.35 | 2.35 | 2.17 |
| array/indexOf | 1000 | 4208.10 | 4847.28 | 4606.51 |
| dom/create-elements | 2000 | 22.18 | — | — |
| dom/set-attributes | 6000 | 15.89 | — | — |
| dom/read-attributes | 3000 | 16.39 | — | — |
| dom/modify-text | 2000 | 17.51 | — | — |
| mixed/csv-parse | 11000 | 29.12 | 92.02 | 126.34 |
| mixed/text-search | 40000 | 8.39 | 14.75 | 11.50 |
| mixed/fibonacci | 10000 | 10.69 | 15.46 | 15.37 |
| mixed/matrix-multiply | 125000 | 1.17 | 0.56 | 0.51 |
| mixed/sieve | 200000 | 6.40 | 2.99 | 2.30 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.20x slower | 3.49x slower |
| string/concat-long | 1.11x slower | 4.98x slower |
| string/indexOf | 1.04x slower | 3.25x slower |
| string/includes | 1.04x slower | 2.42x slower |
| string/split | 4.33x slower | 5.67x slower |
| string/replace | 1.21x slower | 1.13x slower |
| string/case-convert | 1.86x slower | 1.83x slower |
| string/substring | 1.83x slower | 2.24x slower |
| string/trim | 1.94x slower | 2.17x slower |
| string/startsWith-endsWith | 1.75x faster | 2.23x faster |
| array/push-pop | 3.00x faster | 2.99x faster |
| array/sort-i32 | 1.32x slower | 1.16x slower |
| array/map-filter | 1.43x faster | 1.55x faster |
| array/reduce | 4.46x faster | 6.65x faster |
| array/indexOf | 1.15x slower | 1.09x slower |
| array/slice | 1.69x slower | 2.70x faster |
| array/reverse | 1.81x faster | 1.37x faster |
| array/forEach | 2.60x faster | 1.73x faster |
| array/find | 1.60x slower | 1.34x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 3.16x slower | 4.34x slower |
| mixed/text-search | 1.76x slower | 1.37x slower |
| mixed/fibonacci | 1.45x slower | 1.44x slower |
| mixed/matrix-multiply | 2.09x faster | 2.28x faster |
| mixed/sieve | 2.14x faster | 2.78x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 28.2KB | 41.1KB |
| string/concat-long | 747B | 10.8KB |
| string/indexOf | 453B | 11.5KB |
| string/includes | 461B | 11.5KB |
| string/split | 46.7KB | 68.7KB |
| string/replace | 47.2KB | 69.5KB |
| string/case-convert | 51.6KB | 77.5KB |
| string/substring | 836B | 10.2KB |
| string/trim | 40.1KB | 60.9KB |
| string/startsWith-endsWith | 41.4KB | 62.4KB |
| array/push-pop | 185B | 20.8KB |
| array/sort-i32 | 654B | 21.3KB |
| array/map-filter | 637B | 21.3KB |
| array/reduce | 172B | 20.7KB |
| array/indexOf | 253B | 22.2KB |
| array/slice | 231B | 22.6KB |
| array/reverse | 229B | 20.9KB |
| array/forEach | 172B | 20.7KB |
| array/find | 34.6KB | 49.9KB |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 58.9KB | 84.5KB |
| mixed/text-search | 48.4KB | 71.5KB |
| mixed/fibonacci | 411B | 1.2KB |
| mixed/matrix-multiply | 963B | 22.2KB |
| mixed/sieve | 451B | 21.8KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 549.2ms | 1751.6ms | 290.8ms | 1788.6ms |
| string/concat-long | 182.3ms | 478.1ms | 167.0ms | 577.5ms |
| string/indexOf | 160.7ms | 471.5ms | 167.4ms | 605.1ms |
| string/includes | 154.5ms | 466.6ms | 148.3ms | 617.2ms |
| string/split | 392.8ms | 1963.9ms | 362.0ms | 2149.3ms |
| string/replace | 322.7ms | 1892.5ms | 387.9ms | 2114.0ms |
| string/case-convert | 314.1ms | 1982.7ms | 375.3ms | 2156.0ms |
| string/substring | 140.7ms | 493.2ms | 159.9ms | 596.3ms |
| string/trim | 293.7ms | 1918.1ms | 291.6ms | 2119.2ms |
| string/startsWith-endsWith | 267.6ms | 1862.6ms | 294.5ms | 2101.2ms |
| array/push-pop | 211.9ms | 370.1ms | 221.6ms | 510.3ms |
| array/sort-i32 | 229.6ms | 464.8ms | 288.3ms | 561.7ms |
| array/map-filter | 249.3ms | 493.0ms | 251.0ms | 567.7ms |
| array/reduce | 213.4ms | 372.8ms | 269.1ms | 519.7ms |
| array/indexOf | 245.5ms | 378.5ms | 256.9ms | 517.2ms |
| array/slice | 232.6ms | 388.4ms | 235.7ms | 548.2ms |
| array/reverse | 203.1ms | 389.8ms | 263.6ms | 510.8ms |
| array/forEach | 219.2ms | 360.8ms | 262.5ms | 512.0ms |
| array/find | 251.7ms | 1701.0ms | 292.7ms | 1841.8ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 408.4ms | 2112.5ms | 456.8ms | 2229.4ms |
| mixed/text-search | 304.2ms | 1933.3ms | 373.0ms | 2177.3ms |
| mixed/fibonacci | 61.87ms | 386.6ms | 61.63ms | 465.2ms |
| mixed/matrix-multiply | 259.5ms | 495.2ms | 304.3ms | 592.5ms |
| mixed/sieve | 274.2ms | 484.2ms | 268.9ms | 585.2ms |
