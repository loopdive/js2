# js2wasm Benchmark Results

Date: 2026-12-29
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.033ms | 0.138ms | 0.041ms | 0.029ms | native |
| string/concat-long | 0.003ms | 0.003ms | 0.004ms | 0.002ms | native |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | 0.007ms | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.008ms | 0.008ms | gc-native |
| string/split | 0.302ms | 0.246ms | 0.249ms | 0.181ms | native |
| string/replace | 0.066ms | 0.048ms | 0.058ms | 0.038ms | native |
| string/case-convert | 0.043ms | 0.063ms | 0.069ms | 0.072ms | js |
| string/substring | 0.081ms | 0.052ms | 0.060ms | 0.041ms | native |
| string/trim | 0.113ms | 0.191ms | 0.179ms | 0.098ms | native |
| string/startsWith-endsWith | 0.392ms | 0.205ms | 0.152ms | 0.079ms | native |
| array/push-pop | 1.20ms | 0.394ms | 0.070ms | 0.069ms | native |
| array/sort-i32 | 0.496ms | 0.536ms | 0.512ms | 0.454ms | native |
| array/map-filter | 0.106ms | 0.071ms | 0.046ms | 0.035ms | native |
| array/reduce | 1.74ms | 0.385ms | 0.123ms | 0.121ms | native |
| array/indexOf | 4.24ms | 4.85ms | 4.16ms | 4.31ms | linear-memory |
| array/slice | 0.030ms | 0.042ms | 0.005ms | 0.004ms | native |
| array/reverse | 5.39ms | 2.94ms | 3.53ms | 3.92ms | gc-native |
| array/forEach | 0.045ms | 0.018ms | 0.012ms | 0.012ms | native |
| array/find | 0.226ms | 0.360ms | 0.227ms | 0.169ms | native |
| dom/create-elements | 0.053ms | 0.062ms | 0.059ms | — | js |
| dom/set-attributes | 0.104ms | 0.078ms | 0.078ms | — | linear-memory |
| dom/read-attributes | 0.063ms | 0.066ms | 0.067ms | — | js |
| dom/modify-text | 0.052ms | 0.058ms | 0.057ms | — | js |
| mixed/csv-parse | 0.319ms | 0.550ms | 0.401ms | 0.322ms | js |
| mixed/text-search | 0.331ms | 0.328ms | 0.364ms | 0.204ms | native |
| mixed/fibonacci | 0.106ms | 0.029ms | 0.029ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.148ms | 0.066ms | 0.048ms | 0.037ms | native |
| mixed/sieve | 1.30ms | 0.614ms | 0.576ms | 0.357ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.26 | 13.76 | 4.05 | 2.90 |
| string/concat-long | 1000 | 2.69 | 3.31 | 3.88 | 2.40 |
| string/indexOf | 1000 | 12.24 | 6.86 | 8.09 | 7.38 |
| string/includes | 1000 | 12.28 | 7.00 | 8.21 | 7.96 |
| string/split | 10000 | 30.16 | 24.63 | 24.92 | 18.13 |
| string/replace | 1000 | 65.96 | 48.09 | 58.24 | 38.14 |
| string/case-convert | 2000 | 21.54 | 31.33 | 34.31 | 36.23 |
| string/substring | 10000 | 8.08 | 5.16 | 5.95 | 4.09 |
| string/trim | 10000 | 11.26 | 19.12 | 17.86 | 9.78 |
| string/startsWith-endsWith | 20000 | 19.60 | 10.24 | 7.59 | 3.95 |
| array/map-filter | 30000 | 3.52 | 2.36 | 1.53 | 1.17 |
| array/indexOf | 1000 | 4238.33 | 4850.36 | 4155.24 | 4306.63 |
| dom/create-elements | 2000 | 26.57 | 30.91 | 29.69 | — |
| dom/set-attributes | 6000 | 17.34 | 13.05 | 13.04 | — |
| dom/read-attributes | 3000 | 20.85 | 21.84 | 22.31 | — |
| dom/modify-text | 2000 | 25.95 | 29.10 | 28.47 | — |
| mixed/csv-parse | 11000 | 29.02 | 49.97 | 36.49 | 29.25 |
| mixed/text-search | 40000 | 8.29 | 8.19 | 9.10 | 5.11 |
| mixed/fibonacci | 10000 | 10.56 | 2.87 | 2.86 | 3.03 |
| mixed/matrix-multiply | 125000 | 1.18 | 0.53 | 0.39 | 0.30 |
| mixed/sieve | 200000 | 6.48 | 3.07 | 2.88 | 1.78 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.22x slower | 1.24x slower | 1.13x faster |
| string/concat-long | 1.23x slower | 1.44x slower | 1.12x faster |
| string/indexOf | 1.79x faster | 1.51x faster | 1.66x faster |
| string/includes | 1.75x faster | 1.50x faster | 1.54x faster |
| string/split | 1.22x faster | 1.21x faster | 1.66x faster |
| string/replace | 1.37x faster | 1.13x faster | 1.73x faster |
| string/case-convert | 1.45x slower | 1.59x slower | 1.68x slower |
| string/substring | 1.56x faster | 1.36x faster | 1.98x faster |
| string/trim | 1.70x slower | 1.59x slower | 1.15x faster |
| string/startsWith-endsWith | 1.91x faster | 2.58x faster | 4.96x faster |
| array/push-pop | 3.05x faster | 17.07x faster | 17.36x faster |
| array/sort-i32 | 1.08x slower | 1.03x slower | 1.09x faster |
| array/map-filter | 1.49x faster | 2.30x faster | 3.01x faster |
| array/reduce | 4.53x faster | 14.18x faster | 14.38x faster |
| array/indexOf | 1.14x slower | 1.02x faster | 1.02x slower |
| array/slice | 1.40x slower | 6.56x faster | 7.74x faster |
| array/reverse | 1.83x faster | 1.52x faster | 1.37x faster |
| array/forEach | 2.52x faster | 3.78x faster | 3.84x faster |
| array/find | 1.59x slower | 1.00x slower | 1.34x faster |
| dom/create-elements | 1.16x slower | 1.12x slower | — |
| dom/set-attributes | 1.33x faster | 1.33x faster | — |
| dom/read-attributes | 1.05x slower | 1.07x slower | — |
| dom/modify-text | 1.12x slower | 1.10x slower | — |
| mixed/csv-parse | 1.72x slower | 1.26x slower | 1.01x slower |
| mixed/text-search | 1.01x faster | 1.10x slower | 1.62x faster |
| mixed/fibonacci | 3.68x faster | 3.69x faster | 3.49x faster |
| mixed/matrix-multiply | 2.23x faster | 3.07x faster | 4.00x faster |
| mixed/sieve | 2.11x faster | 2.25x faster | 3.63x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.6KB | 38.7KB |
| string/concat-long | 1.3KB | 9.2KB | 42.7KB |
| string/indexOf | 593B | 6.7KB | 38.7KB |
| string/includes | 602B | 6.7KB | 38.7KB |
| string/split | 50.0KB | 104.0KB | 150.7KB |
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
| dom/create-elements | 6.6KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.7KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 58.2KB | 129.2KB | 178.7KB |
| mixed/text-search | 47.1KB | 95.5KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 302.3ms | 90.05ms | 94.05ms | 7999.3ms | 78.05ms | 63.87ms |
| string/concat-long | 166.3ms | 40.68ms | 133.9ms | 272.6ms | 130.1ms | 64.74ms |
| string/indexOf | 104.3ms | 33.57ms | 106.8ms | 239.4ms | 110.3ms | 64.68ms |
| string/includes | 91.21ms | 36.58ms | 95.25ms | 234.8ms | 96.45ms | 66.03ms |
| string/split | 378.6ms | 1564.0ms | 346.0ms | 1595.5ms | 300.3ms | 1529.5ms |
| string/replace | 361.3ms | 6411.3ms | 340.5ms | 1521.1ms | 301.1ms | 2932.7ms |
| string/case-convert | 192.6ms | 1566.2ms | 209.2ms | 1431.4ms | 208.7ms | 2829.1ms |
| string/substring | 78.51ms | 28.14ms | 95.78ms | 201.2ms | 90.89ms | 63.32ms |
| string/trim | 165.7ms | 1475.4ms | 186.7ms | 1305.7ms | 177.5ms | 2633.8ms |
| string/startsWith-endsWith | 156.4ms | 1578.4ms | 182.6ms | 1309.7ms | 186.1ms | 2746.0ms |
| array/push-pop | 33.21ms | 24.01ms | 25.98ms | 79.89ms | 25.27ms | 19.71ms |
| array/sort-i32 | 57.45ms | 25.03ms | 47.26ms | 110.8ms | 45.74ms | 27.85ms |
| array/map-filter | 50.45ms | 23.44ms | 42.14ms | 97.39ms | 42.37ms | 27.58ms |
| array/reduce | 32.15ms | 22.71ms | 32.26ms | 77.02ms | 32.50ms | 19.30ms |
| array/indexOf | 43.14ms | 18.39ms | 34.33ms | 77.26ms | 34.79ms | 22.03ms |
| array/slice | 33.80ms | 19.47ms | 34.42ms | 162.5ms | 38.34ms | 42.17ms |
| array/reverse | 31.76ms | 19.27ms | 30.72ms | 80.47ms | 32.32ms | 20.40ms |
| array/forEach | 33.67ms | 17.29ms | 33.10ms | 80.30ms | 35.65ms | 19.25ms |
| array/find | 41.24ms | 91.33ms | 42.13ms | 270.2ms | 45.34ms | 129.2ms |
| dom/create-elements | 232.7ms | 5745.8ms | 144.4ms | 15.74ms | — | — |
| dom/set-attributes | 291.7ms | 7162.4ms | 106.5ms | 18.47ms | — | — |
| dom/read-attributes | 101.7ms | 2389.1ms | 109.7ms | 18.92ms | — | — |
| dom/modify-text | 92.48ms | 6483.9ms | 102.2ms | 14.24ms | — | — |
| mixed/csv-parse | 367.4ms | 1459.9ms | 393.8ms | 1792.7ms | 376.4ms | 1377.4ms |
| mixed/text-search | 251.5ms | 1492.3ms | 288.3ms | 1320.7ms | 278.5ms | 6853.2ms |
| mixed/fibonacci | 72.18ms | 15.35ms | 58.00ms | 65.65ms | 53.55ms | 16.22ms |
| mixed/matrix-multiply | 68.10ms | 23.51ms | 63.47ms | 206.8ms | 53.85ms | 59.83ms |
| mixed/sieve | 56.90ms | 31.52ms | 57.67ms | 204.9ms | 79.41ms | 50.62ms |
