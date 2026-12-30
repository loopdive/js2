# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.031ms | 0.129ms | 0.037ms | 0.029ms | native |
| string/concat-long | 0.003ms | 0.003ms | 0.004ms | 0.002ms | native |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | 0.007ms | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.008ms | 0.008ms | gc-native |
| string/split | 0.275ms | 0.222ms | 0.235ms | 0.159ms | native |
| string/replace | 0.066ms | 0.048ms | 0.052ms | 0.031ms | native |
| string/case-convert | 0.044ms | 0.060ms | 0.067ms | 0.063ms | js |
| string/substring | 0.084ms | 0.051ms | 0.059ms | 0.041ms | native |
| string/trim | 0.115ms | 0.182ms | 0.161ms | 0.090ms | native |
| string/startsWith-endsWith | 0.388ms | 0.196ms | 0.136ms | 0.074ms | native |
| array/push-pop | 1.12ms | 0.379ms | 0.071ms | 0.069ms | native |
| array/sort-i32 | 0.485ms | 0.530ms | 0.508ms | 0.451ms | native |
| array/map-filter | 0.106ms | 0.070ms | 0.045ms | 0.035ms | native |
| array/reduce | 1.69ms | 0.372ms | 0.122ms | 0.120ms | native |
| array/indexOf | 4.21ms | 4.81ms | 4.14ms | 4.27ms | linear-memory |
| array/slice | 0.024ms | 0.040ms | 0.005ms | 0.004ms | native |
| array/reverse | 5.32ms | 2.94ms | 3.50ms | 3.92ms | gc-native |
| array/forEach | 0.046ms | 0.017ms | 0.012ms | 0.012ms | native |
| array/find | 0.227ms | 0.359ms | 0.226ms | 0.170ms | native |
| dom/create-elements | 0.048ms | 0.051ms | 0.052ms | — | js |
| dom/set-attributes | 0.102ms | 0.078ms | 0.079ms | — | gc-native |
| dom/read-attributes | 0.055ms | 0.053ms | 0.056ms | — | gc-native |
| dom/modify-text | 0.050ms | 0.049ms | 0.047ms | — | linear-memory |
| mixed/csv-parse | 0.307ms | 0.517ms | 0.368ms | 0.291ms | native |
| mixed/text-search | 0.324ms | 0.299ms | 0.334ms | 0.189ms | native |
| mixed/fibonacci | 0.105ms | 0.029ms | 0.029ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.148ms | 0.066ms | 0.048ms | 0.038ms | native |
| mixed/sieve | 1.30ms | 0.606ms | 0.479ms | 0.344ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.10 | 12.88 | 3.65 | 2.89 |
| string/concat-long | 1000 | 2.75 | 3.35 | 3.61 | 2.39 |
| string/indexOf | 1000 | 12.20 | 6.86 | 8.11 | 7.32 |
| string/includes | 1000 | 12.24 | 6.99 | 8.25 | 7.91 |
| string/split | 10000 | 27.45 | 22.18 | 23.48 | 15.93 |
| string/replace | 1000 | 65.92 | 48.14 | 51.66 | 30.67 |
| string/case-convert | 2000 | 21.80 | 29.97 | 33.46 | 31.65 |
| string/substring | 10000 | 8.35 | 5.11 | 5.91 | 4.06 |
| string/trim | 10000 | 11.46 | 18.24 | 16.05 | 9.01 |
| string/startsWith-endsWith | 20000 | 19.40 | 9.78 | 6.82 | 3.68 |
| array/map-filter | 30000 | 3.53 | 2.35 | 1.51 | 1.16 |
| array/indexOf | 1000 | 4211.65 | 4811.31 | 4138.62 | 4273.13 |
| dom/create-elements | 2000 | 23.99 | 25.44 | 26.03 | — |
| dom/set-attributes | 6000 | 17.04 | 13.04 | 13.17 | — |
| dom/read-attributes | 3000 | 18.40 | 17.77 | 18.68 | — |
| dom/modify-text | 2000 | 24.91 | 24.60 | 23.72 | — |
| mixed/csv-parse | 11000 | 27.95 | 46.98 | 33.42 | 26.45 |
| mixed/text-search | 40000 | 8.09 | 7.46 | 8.35 | 4.72 |
| mixed/fibonacci | 10000 | 10.53 | 2.86 | 2.85 | 3.02 |
| mixed/matrix-multiply | 125000 | 1.18 | 0.53 | 0.38 | 0.30 |
| mixed/sieve | 200000 | 6.48 | 3.03 | 2.39 | 1.72 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.16x slower | 1.18x slower | 1.07x faster |
| string/concat-long | 1.22x slower | 1.31x slower | 1.15x faster |
| string/indexOf | 1.78x faster | 1.50x faster | 1.67x faster |
| string/includes | 1.75x faster | 1.48x faster | 1.55x faster |
| string/split | 1.24x faster | 1.17x faster | 1.72x faster |
| string/replace | 1.37x faster | 1.28x faster | 2.15x faster |
| string/case-convert | 1.38x slower | 1.54x slower | 1.45x slower |
| string/substring | 1.63x faster | 1.41x faster | 2.06x faster |
| string/trim | 1.59x slower | 1.40x slower | 1.27x faster |
| string/startsWith-endsWith | 1.98x faster | 2.84x faster | 5.27x faster |
| array/push-pop | 2.95x faster | 15.88x faster | 16.34x faster |
| array/sort-i32 | 1.09x slower | 1.05x slower | 1.08x faster |
| array/map-filter | 1.51x faster | 2.33x faster | 3.06x faster |
| array/reduce | 4.55x faster | 13.88x faster | 14.09x faster |
| array/indexOf | 1.14x slower | 1.02x faster | 1.01x slower |
| array/slice | 1.68x slower | 5.20x faster | 6.15x faster |
| array/reverse | 1.81x faster | 1.52x faster | 1.36x faster |
| array/forEach | 2.67x faster | 3.88x faster | 3.94x faster |
| array/find | 1.58x slower | 1.00x faster | 1.33x faster |
| dom/create-elements | 1.06x slower | 1.08x slower | — |
| dom/set-attributes | 1.31x faster | 1.29x faster | — |
| dom/read-attributes | 1.04x faster | 1.01x slower | — |
| dom/modify-text | 1.01x faster | 1.05x faster | — |
| mixed/csv-parse | 1.68x slower | 1.20x slower | 1.06x faster |
| mixed/text-search | 1.08x faster | 1.03x slower | 1.72x faster |
| mixed/fibonacci | 3.68x faster | 3.69x faster | 3.49x faster |
| mixed/matrix-multiply | 2.22x faster | 3.10x faster | 3.87x faster |
| mixed/sieve | 2.14x faster | 2.71x faster | 3.77x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.0KB | 38.7KB |
| string/concat-long | 1.3KB | 9.6KB | 42.7KB |
| string/indexOf | 593B | 6.9KB | 38.7KB |
| string/includes | 602B | 6.9KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 158.7KB |
| string/replace | 49.5KB | 88.5KB | 130.7KB |
| string/case-convert | 50.9KB | 94.8KB | 126.7KB |
| string/substring | 438B | 6.2KB | 38.7KB |
| string/trim | 39.3KB | 77.5KB | 110.7KB |
| string/startsWith-endsWith | 40.7KB | 78.6KB | 110.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 34.6KB |
| array/map-filter | 625B | 1.4KB | 30.6KB |
| array/reduce | 154B | 481B | 30.6KB |
| array/indexOf | 220B | 559B | 30.6KB |
| array/slice | 222B | 3.9KB | 34.7KB |
| array/reverse | 216B | 572B | 30.6KB |
| array/forEach | 154B | 480B | 30.6KB |
| array/find | 4.1KB | 1.1KB | 38.6KB |
| dom/create-elements | 6.6KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.7KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 58.1KB | 129.9KB | 194.7KB |
| mixed/text-search | 47.1KB | 96.0KB | 146.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.6KB | 38.7KB |
| mixed/sieve | 453B | 5.0KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 297.0ms | 73.03ms | 94.44ms | 4744.9ms | 75.68ms | 62.88ms |
| string/concat-long | 160.5ms | 41.83ms | 136.6ms | 285.0ms | 128.8ms | 68.28ms |
| string/indexOf | 101.1ms | 38.25ms | 110.9ms | 247.9ms | 106.6ms | 67.67ms |
| string/includes | 88.98ms | 30.94ms | 96.78ms | 240.8ms | 96.31ms | 70.59ms |
| string/split | 373.7ms | 2820.8ms | 320.1ms | 1575.8ms | 298.2ms | 2808.0ms |
| string/replace | 325.0ms | 1461.8ms | 326.0ms | 1481.9ms | 296.8ms | 1506.3ms |
| string/case-convert | 191.3ms | 2797.4ms | 208.5ms | 1410.8ms | 217.6ms | 1482.1ms |
| string/substring | 77.14ms | 26.50ms | 98.44ms | 197.9ms | 92.77ms | 61.45ms |
| string/trim | 154.1ms | 6103.1ms | 181.8ms | 1287.5ms | 180.1ms | 7296.8ms |
| string/startsWith-endsWith | 202.9ms | 2781.9ms | 214.3ms | 1295.5ms | 231.2ms | 1564.1ms |
| array/push-pop | 32.12ms | 23.51ms | 25.46ms | 71.72ms | 24.48ms | 22.25ms |
| array/sort-i32 | 57.28ms | 26.27ms | 47.61ms | 100.2ms | 38.53ms | 27.09ms |
| array/map-filter | 48.56ms | 23.05ms | 43.14ms | 90.55ms | 38.56ms | 25.46ms |
| array/reduce | 28.66ms | 23.22ms | 28.43ms | 72.24ms | 28.46ms | 18.62ms |
| array/indexOf | 38.12ms | 17.82ms | 32.34ms | 73.01ms | 32.75ms | 19.16ms |
| array/slice | 30.35ms | 20.15ms | 31.91ms | 159.3ms | 31.87ms | 46.86ms |
| array/reverse | 33.61ms | 18.10ms | 27.67ms | 75.48ms | 29.81ms | 20.12ms |
| array/forEach | 32.57ms | 17.05ms | 28.27ms | 71.79ms | 28.69ms | 18.47ms |
| array/find | 42.66ms | 96.08ms | 46.33ms | 267.0ms | 46.30ms | 122.0ms |
| dom/create-elements | 384.3ms | 1309.6ms | 107.9ms | 16.60ms | — | — |
| dom/set-attributes | 274.0ms | 2686.6ms | 89.44ms | 16.39ms | — | — |
| dom/read-attributes | 99.12ms | 1105.9ms | 95.60ms | 17.23ms | — | — |
| dom/modify-text | 83.70ms | 2531.1ms | 87.29ms | 16.82ms | — | — |
| mixed/csv-parse | 345.5ms | 1412.1ms | 366.0ms | 1746.4ms | 341.8ms | 1485.6ms |
| mixed/text-search | 239.6ms | 1428.0ms | 277.5ms | 1302.7ms | 261.9ms | 1455.5ms |
| mixed/fibonacci | 64.87ms | 16.26ms | 57.24ms | 63.70ms | 56.59ms | 14.04ms |
| mixed/matrix-multiply | 62.03ms | 23.40ms | 53.08ms | 210.8ms | 48.66ms | 51.25ms |
| mixed/sieve | 56.07ms | 31.00ms | 53.35ms | 207.1ms | 59.50ms | 50.78ms |
