# js2wasm Benchmark Results

Date: 2026-12-29
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.021ms | 0.103ms | 0.036ms | 0.018ms | native |
| string/concat-long | 0.002ms | 0.002ms | 0.003ms | 0.002ms | native |
| string/indexOf | 0.011ms | 0.006ms | 0.008ms | 0.007ms | gc-native |
| string/includes | 0.011ms | 0.006ms | 0.008ms | 0.008ms | gc-native |
| string/split | 0.251ms | 0.193ms | 0.232ms | 0.159ms | native |
| string/replace | 0.058ms | 0.037ms | 0.045ms | 0.029ms | native |
| string/case-convert | 0.034ms | 0.052ms | 0.058ms | 0.049ms | js |
| string/substring | 0.054ms | 0.039ms | 0.047ms | 0.036ms | native |
| string/trim | 0.095ms | 0.136ms | 0.134ms | 0.079ms | native |
| string/startsWith-endsWith | 0.227ms | 0.149ms | 0.108ms | 0.065ms | native |
| array/push-pop | 1.11ms | 0.376ms | 0.041ms | 0.040ms | native |
| array/sort-i32 | 0.416ms | 0.464ms | 0.438ms | 0.380ms | native |
| array/map-filter | 0.107ms | 0.043ms | 0.046ms | 0.021ms | native |
| array/reduce | 1.07ms | 0.381ms | 0.087ms | 0.086ms | native |
| array/indexOf | 2.63ms | 3.39ms | 2.35ms | 2.38ms | linear-memory |
| array/slice | 0.018ms | 0.017ms | 0.005ms | 0.005ms | native |
| array/reverse | 4.80ms | 1.95ms | 2.63ms | 2.81ms | gc-native |
| array/forEach | 0.036ms | 0.011ms | 0.009ms | 0.009ms | native |
| array/find | 0.165ms | 0.199ms | 0.133ms | 0.123ms | native |
| dom/create-elements | 0.024ms | 0.024ms | 0.025ms | — | js |
| dom/set-attributes | 0.063ms | 0.055ms | 0.054ms | — | linear-memory |
| dom/read-attributes | 0.037ms | 0.034ms | 0.034ms | — | gc-native |
| dom/modify-text | 0.017ms | 0.018ms | 0.018ms | — | js |
| mixed/csv-parse | 0.289ms | 0.379ms | 0.383ms | 0.286ms | native |
| mixed/text-search | 0.204ms | 0.221ms | 0.273ms | 0.186ms | native |
| mixed/fibonacci | 0.065ms | 0.026ms | 0.026ms | 0.025ms | native |
| mixed/matrix-multiply | 0.110ms | 0.041ms | 0.029ms | 0.026ms | native |
| mixed/sieve | 1.19ms | 0.525ms | 0.311ms | 0.135ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.12 | 10.28 | 3.57 | 1.79 |
| string/concat-long | 1000 | 2.49 | 2.08 | 2.77 | 1.69 |
| string/indexOf | 1000 | 11.18 | 5.73 | 7.57 | 7.00 |
| string/includes | 1000 | 10.98 | 5.77 | 7.69 | 7.50 |
| string/split | 10000 | 25.12 | 19.26 | 23.23 | 15.93 |
| string/replace | 1000 | 57.77 | 36.83 | 44.83 | 28.66 |
| string/case-convert | 2000 | 17.07 | 26.19 | 28.88 | 24.54 |
| string/substring | 10000 | 5.35 | 3.94 | 4.65 | 3.62 |
| string/trim | 10000 | 9.48 | 13.60 | 13.41 | 7.87 |
| string/startsWith-endsWith | 20000 | 11.33 | 7.43 | 5.41 | 3.25 |
| array/map-filter | 30000 | 3.57 | 1.44 | 1.52 | 0.70 |
| array/indexOf | 1000 | 2631.10 | 3385.29 | 2354.15 | 2375.14 |
| dom/create-elements | 2000 | 11.99 | 12.04 | 12.66 | — |
| dom/set-attributes | 6000 | 10.47 | 9.25 | 9.02 | — |
| dom/read-attributes | 3000 | 12.19 | 11.20 | 11.32 | — |
| dom/modify-text | 2000 | 8.53 | 9.19 | 9.10 | — |
| mixed/csv-parse | 11000 | 26.28 | 34.46 | 34.84 | 26.02 |
| mixed/text-search | 40000 | 5.09 | 5.51 | 6.81 | 4.65 |
| mixed/fibonacci | 10000 | 6.46 | 2.57 | 2.58 | 2.55 |
| mixed/matrix-multiply | 125000 | 0.88 | 0.33 | 0.23 | 0.21 |
| mixed/sieve | 200000 | 5.94 | 2.62 | 1.55 | 0.67 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.84x slower | 1.68x slower | 1.18x faster |
| string/concat-long | 1.19x faster | 1.11x slower | 1.47x faster |
| string/indexOf | 1.95x faster | 1.48x faster | 1.60x faster |
| string/includes | 1.90x faster | 1.43x faster | 1.46x faster |
| string/split | 1.30x faster | 1.08x faster | 1.58x faster |
| string/replace | 1.57x faster | 1.29x faster | 2.02x faster |
| string/case-convert | 1.53x slower | 1.69x slower | 1.44x slower |
| string/substring | 1.36x faster | 1.15x faster | 1.48x faster |
| string/trim | 1.43x slower | 1.41x slower | 1.20x faster |
| string/startsWith-endsWith | 1.53x faster | 2.09x faster | 3.49x faster |
| array/push-pop | 2.95x faster | 27.26x faster | 27.71x faster |
| array/sort-i32 | 1.12x slower | 1.05x slower | 1.09x faster |
| array/map-filter | 2.48x faster | 2.35x faster | 5.13x faster |
| array/reduce | 2.81x faster | 12.33x faster | 12.41x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.11x faster |
| array/slice | 1.02x faster | 3.23x faster | 3.54x faster |
| array/reverse | 2.46x faster | 1.83x faster | 1.71x faster |
| array/forEach | 3.41x faster | 4.16x faster | 4.19x faster |
| array/find | 1.21x slower | 1.24x faster | 1.34x faster |
| dom/create-elements | 1.00x slower | 1.06x slower | — |
| dom/set-attributes | 1.13x faster | 1.16x faster | — |
| dom/read-attributes | 1.09x faster | 1.08x faster | — |
| dom/modify-text | 1.08x slower | 1.07x slower | — |
| mixed/csv-parse | 1.31x slower | 1.33x slower | 1.01x faster |
| mixed/text-search | 1.08x slower | 1.34x slower | 1.09x faster |
| mixed/fibonacci | 2.51x faster | 2.50x faster | 2.53x faster |
| mixed/matrix-multiply | 2.68x faster | 3.82x faster | 4.26x faster |
| mixed/sieve | 2.26x faster | 3.82x faster | 8.82x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.8KB | 38.7KB |
| string/concat-long | 1.3KB | 9.5KB | 42.7KB |
| string/indexOf | 593B | 7.0KB | 38.7KB |
| string/includes | 602B | 7.0KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 150.7KB |
| string/replace | 49.6KB | 88.6KB | 130.7KB |
| string/case-convert | 50.9KB | 94.5KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.4KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.5KB | 114.7KB |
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
| mixed/csv-parse | 58.2KB | 129.5KB | 178.7KB |
| mixed/text-search | 47.1KB | 95.9KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 264.1ms | 98.10ms | 88.11ms | 953.5ms | 71.44ms | 60.08ms |
| string/concat-long | 153.8ms | 43.47ms | 134.6ms | 279.2ms | 107.9ms | 67.22ms |
| string/indexOf | 97.59ms | 37.41ms | 103.7ms | 245.7ms | 99.50ms | 70.17ms |
| string/includes | 87.62ms | 34.30ms | 84.75ms | 236.3ms | 88.86ms | 66.51ms |
| string/split | 344.2ms | 13695.0ms | 293.6ms | 1447.7ms | 389.0ms | 8794.5ms |
| string/replace | 266.2ms | 1379.3ms | 270.1ms | 1319.4ms | 317.0ms | 3705.8ms |
| string/case-convert | 177.3ms | 3098.5ms | 199.2ms | 1233.2ms | 197.7ms | 1492.4ms |
| string/substring | 68.53ms | 29.34ms | 86.49ms | 205.9ms | 76.17ms | 61.54ms |
| string/trim | 135.4ms | 2796.7ms | 156.5ms | 1123.9ms | 155.8ms | 1427.9ms |
| string/startsWith-endsWith | 171.2ms | 8647.1ms | 184.4ms | 1170.8ms | 169.3ms | 8668.4ms |
| array/push-pop | 36.05ms | 24.99ms | 27.48ms | 86.81ms | 25.70ms | 21.81ms |
| array/sort-i32 | 47.65ms | 24.81ms | 43.58ms | 111.0ms | 39.21ms | 27.70ms |
| array/map-filter | 42.94ms | 27.62ms | 39.99ms | 105.7ms | 36.41ms | 29.06ms |
| array/reduce | 36.16ms | 27.49ms | 31.65ms | 88.25ms | 30.40ms | 23.91ms |
| array/indexOf | 39.54ms | 20.90ms | 33.50ms | 93.84ms | 31.77ms | 22.37ms |
| array/slice | 32.06ms | 24.26ms | 31.85ms | 162.5ms | 34.27ms | 44.15ms |
| array/reverse | 35.32ms | 24.18ms | 35.55ms | 94.67ms | 29.07ms | 23.13ms |
| array/forEach | 30.60ms | 20.86ms | 29.10ms | 89.13ms | 31.71ms | 20.45ms |
| array/find | 40.36ms | 97.16ms | 44.33ms | 260.4ms | 42.47ms | 111.1ms |
| dom/create-elements | 229.0ms | 3016.8ms | 92.81ms | 18.01ms | — | — |
| dom/set-attributes | 228.1ms | 8048.2ms | 83.56ms | 20.40ms | — | — |
| dom/read-attributes | 82.98ms | 3177.3ms | 86.90ms | 21.13ms | — | — |
| dom/modify-text | 91.04ms | 3047.5ms | 82.59ms | 17.91ms | — | — |
| mixed/csv-parse | 314.2ms | 8519.1ms | 358.1ms | 1461.6ms | 379.6ms | 13799.1ms |
| mixed/text-search | 229.8ms | 1367.8ms | 290.6ms | 1134.5ms | 255.6ms | 3944.6ms |
| mixed/fibonacci | 67.02ms | 18.35ms | 55.38ms | 80.92ms | 57.34ms | 17.76ms |
| mixed/matrix-multiply | 62.17ms | 26.86ms | 57.43ms | 202.1ms | 51.38ms | 50.41ms |
| mixed/sieve | 55.74ms | 35.09ms | 52.10ms | 205.7ms | 58.87ms | 58.03ms |
