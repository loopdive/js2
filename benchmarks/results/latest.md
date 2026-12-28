# js2wasm Benchmark Results

Date: 2026-12-28
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.045ms | 0.191ms | 0.037ms | 0.028ms | native |
| string/concat-long | 0.005ms | 0.005ms | 0.004ms | 0.002ms | native |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | 0.007ms | gc-native |
| string/includes | 0.013ms | 0.007ms | 0.008ms | 0.008ms | gc-native |
| string/split | 0.288ms | 0.415ms | 0.242ms | 0.179ms | native |
| string/replace | 0.065ms | 0.053ms | 0.057ms | 0.037ms | native |
| string/case-convert | 0.046ms | 0.062ms | 0.068ms | 0.071ms | js |
| string/substring | 0.124ms | 0.050ms | 0.060ms | 0.043ms | native |
| string/trim | 0.230ms | 0.187ms | 0.170ms | 0.094ms | native |
| string/startsWith-endsWith | 0.382ms | 0.196ms | 0.144ms | 0.083ms | native |
| array/push-pop | 1.26ms | 0.408ms | 0.067ms | 0.066ms | native |
| array/sort-i32 | 0.476ms | 0.587ms | 0.530ms | 0.455ms | native |
| array/map-filter | 0.119ms | 0.078ms | 0.044ms | 0.033ms | native |
| array/reduce | 1.71ms | 0.438ms | 0.120ms | 0.123ms | linear-memory |
| array/indexOf | 4.02ms | 5.00ms | 4.25ms | 4.39ms | js |
| array/slice | 0.035ms | 0.035ms | 0.005ms | 0.004ms | native |
| array/reverse | 5.18ms | 2.82ms | 3.36ms | 3.74ms | gc-native |
| array/forEach | 0.051ms | 0.016ms | 0.012ms | 0.011ms | native |
| array/find | 0.225ms | 0.344ms | 0.217ms | 0.161ms | native |
| dom/create-elements | 0.060ms | 1.42ms | 1.49ms | — | js |
| dom/set-attributes | 0.114ms | 4.22ms | 5.99ms | — | js |
| dom/read-attributes | 0.067ms | 2.01ms | 1.99ms | — | js |
| dom/modify-text | 0.052ms | 1.47ms | 1.38ms | — | js |
| mixed/csv-parse | 0.327ms | 0.601ms | 0.394ms | 0.314ms | native |
| mixed/text-search | 0.317ms | 0.313ms | 0.359ms | 0.197ms | native |
| mixed/fibonacci | 0.106ms | 0.028ms | 0.027ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.150ms | 0.066ms | 0.049ms | 0.036ms | native |
| mixed/sieve | 1.36ms | 0.654ms | 0.492ms | 0.343ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 4.46 | 19.08 | 3.74 | 2.75 |
| string/concat-long | 1000 | 4.51 | 4.72 | 3.72 | 2.29 |
| string/indexOf | 1000 | 12.42 | 6.74 | 7.86 | 7.17 |
| string/includes | 1000 | 13.03 | 7.26 | 8.21 | 8.27 |
| string/split | 10000 | 28.83 | 41.55 | 24.15 | 17.95 |
| string/replace | 1000 | 64.82 | 52.76 | 57.08 | 36.54 |
| string/case-convert | 2000 | 23.19 | 30.95 | 34.09 | 35.29 |
| string/substring | 10000 | 12.38 | 4.95 | 6.01 | 4.25 |
| string/trim | 10000 | 22.95 | 18.74 | 16.99 | 9.36 |
| string/startsWith-endsWith | 20000 | 19.11 | 9.79 | 7.18 | 4.15 |
| array/map-filter | 30000 | 3.97 | 2.60 | 1.47 | 1.10 |
| array/indexOf | 1000 | 4024.58 | 4996.45 | 4254.54 | 4391.01 |
| dom/create-elements | 2000 | 30.05 | 708.02 | 743.37 | — |
| dom/set-attributes | 6000 | 18.99 | 703.68 | 998.88 | — |
| dom/read-attributes | 3000 | 22.37 | 668.39 | 662.11 | — |
| dom/modify-text | 2000 | 25.75 | 733.21 | 690.92 | — |
| mixed/csv-parse | 11000 | 29.77 | 54.67 | 35.79 | 28.51 |
| mixed/text-search | 40000 | 7.92 | 7.82 | 8.98 | 4.93 |
| mixed/fibonacci | 10000 | 10.55 | 2.79 | 2.73 | 2.95 |
| mixed/matrix-multiply | 125000 | 1.20 | 0.53 | 0.39 | 0.29 |
| mixed/sieve | 200000 | 6.82 | 3.27 | 2.46 | 1.72 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.28x slower | 1.19x faster | 1.62x faster |
| string/concat-long | 1.05x slower | 1.21x faster | 1.97x faster |
| string/indexOf | 1.84x faster | 1.58x faster | 1.73x faster |
| string/includes | 1.80x faster | 1.59x faster | 1.58x faster |
| string/split | 1.44x slower | 1.19x faster | 1.61x faster |
| string/replace | 1.23x faster | 1.14x faster | 1.77x faster |
| string/case-convert | 1.33x slower | 1.47x slower | 1.52x slower |
| string/substring | 2.50x faster | 2.06x faster | 2.91x faster |
| string/trim | 1.22x faster | 1.35x faster | 2.45x faster |
| string/startsWith-endsWith | 1.95x faster | 2.66x faster | 4.60x faster |
| array/push-pop | 3.08x faster | 18.64x faster | 19.03x faster |
| array/sort-i32 | 1.23x slower | 1.11x slower | 1.05x faster |
| array/map-filter | 1.52x faster | 2.70x faster | 3.59x faster |
| array/reduce | 3.91x faster | 14.29x faster | 13.91x faster |
| array/indexOf | 1.24x slower | 1.06x slower | 1.09x slower |
| array/slice | 1.01x slower | 6.61x faster | 8.49x faster |
| array/reverse | 1.83x faster | 1.54x faster | 1.38x faster |
| array/forEach | 3.18x faster | 4.41x faster | 4.55x faster |
| array/find | 1.52x slower | 1.04x faster | 1.40x faster |
| dom/create-elements | 23.56x slower | 24.74x slower | — |
| dom/set-attributes | 37.06x slower | 52.61x slower | — |
| dom/read-attributes | 29.88x slower | 29.60x slower | — |
| dom/modify-text | 28.47x slower | 26.83x slower | — |
| mixed/csv-parse | 1.84x slower | 1.20x slower | 1.04x faster |
| mixed/text-search | 1.01x faster | 1.13x slower | 1.61x faster |
| mixed/fibonacci | 3.79x faster | 3.87x faster | 3.57x faster |
| mixed/matrix-multiply | 2.28x faster | 3.07x faster | 4.15x faster |
| mixed/sieve | 2.09x faster | 2.78x faster | 3.98x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.6KB | 38.7KB |
| string/concat-long | 1.3KB | 9.2KB | 42.7KB |
| string/indexOf | 593B | 6.7KB | 38.7KB |
| string/includes | 602B | 6.7KB | 38.7KB |
| string/split | 50.0KB | 103.4KB | 150.7KB |
| string/replace | 49.6KB | 88.2KB | 134.7KB |
| string/case-convert | 50.9KB | 94.2KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.1KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.2KB | 114.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 34.6KB |
| array/map-filter | 625B | 1.4KB | 30.6KB |
| array/reduce | 154B | 481B | 30.6KB |
| array/indexOf | 220B | 559B | 30.6KB |
| array/slice | 222B | 3.8KB | 34.7KB |
| array/reverse | 216B | 572B | 30.6KB |
| array/forEach | 154B | 480B | 30.6KB |
| array/find | 4.1KB | 1.1KB | 38.6KB |
| dom/create-elements | 198.0KB | 263.1KB | — |
| dom/set-attributes | 199.2KB | 264.7KB | — |
| dom/read-attributes | 202.6KB | 268.7KB | — |
| dom/modify-text | 200.7KB | 266.3KB | — |
| mixed/csv-parse | 61.7KB | 136.7KB | 186.7KB |
| mixed/text-search | 50.6KB | 102.1KB | 150.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 309.0ms | 85.09ms | 102.6ms | 1397.7ms | 79.59ms | 59.74ms |
| string/concat-long | 178.5ms | 43.12ms | 143.6ms | 278.7ms | 126.0ms | 68.82ms |
| string/indexOf | 134.7ms | 72.06ms | 124.3ms | 281.2ms | 124.5ms | 63.55ms |
| string/includes | 108.2ms | 36.76ms | 107.1ms | 248.1ms | 110.2ms | 69.90ms |
| string/split | 393.2ms | 3441.4ms | 336.9ms | 1552.6ms | 313.9ms | 8693.7ms |
| string/replace | 333.0ms | 8732.1ms | 346.0ms | 1507.9ms | 317.5ms | 8562.8ms |
| string/case-convert | 219.9ms | 8660.5ms | 232.0ms | 1371.2ms | 263.3ms | 8792.5ms |
| string/substring | 83.80ms | 29.51ms | 103.2ms | 188.9ms | 114.5ms | 64.99ms |
| string/trim | 185.0ms | 3312.2ms | 213.8ms | 1231.4ms | 197.5ms | 8537.4ms |
| string/startsWith-endsWith | 204.2ms | 3178.3ms | 221.1ms | 1251.6ms | 233.0ms | 3310.4ms |
| array/push-pop | 35.11ms | 23.93ms | 27.86ms | 68.98ms | 27.46ms | 19.10ms |
| array/sort-i32 | 57.50ms | 29.67ms | 48.79ms | 100.9ms | 39.90ms | 28.01ms |
| array/map-filter | 47.01ms | 22.94ms | 44.70ms | 91.56ms | 45.84ms | 22.55ms |
| array/reduce | 35.60ms | 24.58ms | 30.83ms | 71.94ms | 30.72ms | 18.38ms |
| array/indexOf | 42.07ms | 19.45ms | 34.93ms | 85.41ms | 35.78ms | 22.91ms |
| array/slice | 33.06ms | 19.51ms | 35.64ms | 155.3ms | 36.43ms | 44.71ms |
| array/reverse | 29.60ms | 18.76ms | 28.87ms | 80.88ms | 28.40ms | 19.83ms |
| array/forEach | 31.36ms | 17.49ms | 29.30ms | 71.74ms | 29.39ms | 18.75ms |
| array/find | 45.42ms | 96.78ms | 49.85ms | 264.5ms | 47.62ms | 115.1ms |
| dom/create-elements | 2579.3ms | 683.0ms | 2115.4ms | 3873.5ms | — | — |
| dom/set-attributes | 2156.4ms | 685.9ms | 2042.6ms | 9206.8ms | — | — |
| dom/read-attributes | 2049.4ms | 708.5ms | 1832.5ms | 9249.0ms | — | — |
| dom/modify-text | 2360.9ms | 677.2ms | 2017.3ms | 9173.8ms | — | — |
| mixed/csv-parse | 420.2ms | 3637.8ms | 422.8ms | 1870.1ms | 375.5ms | 1630.2ms |
| mixed/text-search | 239.7ms | 8614.7ms | 290.6ms | 1371.8ms | 291.9ms | 3538.0ms |
| mixed/fibonacci | 65.51ms | 20.71ms | 55.48ms | 69.18ms | 59.59ms | 16.09ms |
| mixed/matrix-multiply | 62.34ms | 26.50ms | 55.53ms | 207.1ms | 55.88ms | 50.38ms |
| mixed/sieve | 59.59ms | 32.45ms | 54.27ms | 198.8ms | 61.00ms | 48.28ms |
