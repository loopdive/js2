# js2wasm Benchmark Results

Date: 2026-12-31
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.027ms | 0.115ms | 0.038ms | 0.028ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.004ms | 0.002ms | native |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | 0.007ms | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.008ms | 0.008ms | gc-native |
| string/split | 0.267ms | 0.222ms | 0.237ms | 0.159ms | native |
| string/replace | 0.066ms | 0.048ms | 0.052ms | 0.029ms | native |
| string/case-convert | 0.041ms | 0.060ms | 0.067ms | 0.059ms | js |
| string/substring | 0.079ms | 0.051ms | 0.059ms | 0.037ms | native |
| string/trim | 0.111ms | 0.182ms | 0.161ms | 0.093ms | native |
| string/startsWith-endsWith | 0.389ms | 0.195ms | 0.136ms | 0.075ms | native |
| array/push-pop | 1.03ms | 0.347ms | 0.070ms | 0.068ms | native |
| array/sort-i32 | 0.481ms | 0.528ms | 0.507ms | 0.452ms | native |
| array/map-filter | 0.092ms | 0.065ms | 0.045ms | 0.034ms | native |
| array/reduce | 1.62ms | 0.337ms | 0.122ms | 0.120ms | native |
| array/indexOf | 4.21ms | 4.81ms | 4.14ms | 4.28ms | linear-memory |
| array/slice | 0.018ms | 0.024ms | 0.004ms | 0.004ms | native |
| array/reverse | 5.34ms | 2.94ms | 3.52ms | 3.92ms | gc-native |
| array/forEach | 0.037ms | 0.014ms | 0.012ms | 0.012ms | native |
| array/find | 0.226ms | 0.359ms | 0.226ms | 0.170ms | native |
| dom/create-elements | 0.033ms | 0.032ms | 0.031ms | — | linear-memory |
| dom/set-attributes | 0.088ms | 0.078ms | 0.069ms | — | linear-memory |
| dom/read-attributes | 0.042ms | 0.043ms | 0.041ms | — | linear-memory |
| dom/modify-text | 0.028ms | 0.032ms | 0.027ms | — | linear-memory |
| mixed/csv-parse | 0.317ms | 0.454ms | 0.371ms | 0.289ms | native |
| mixed/text-search | 0.330ms | 0.299ms | 0.335ms | 0.171ms | native |
| mixed/fibonacci | 0.106ms | 0.029ms | 0.029ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.146ms | 0.065ms | 0.048ms | 0.039ms | native |
| mixed/sieve | 1.23ms | 0.579ms | 0.530ms | 0.340ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.67 | 11.47 | 3.78 | 2.79 |
| string/concat-long | 1000 | 2.59 | 2.98 | 3.61 | 2.39 |
| string/indexOf | 1000 | 12.37 | 6.72 | 8.15 | 7.20 |
| string/includes | 1000 | 12.27 | 6.62 | 8.23 | 7.61 |
| string/split | 10000 | 26.71 | 22.21 | 23.74 | 15.86 |
| string/replace | 1000 | 65.84 | 47.55 | 52.14 | 29.28 |
| string/case-convert | 2000 | 20.59 | 30.06 | 33.40 | 29.25 |
| string/substring | 10000 | 7.86 | 5.12 | 5.91 | 3.71 |
| string/trim | 10000 | 11.12 | 18.25 | 16.07 | 9.31 |
| string/startsWith-endsWith | 20000 | 19.43 | 9.77 | 6.82 | 3.75 |
| array/map-filter | 30000 | 3.08 | 2.16 | 1.52 | 1.15 |
| array/indexOf | 1000 | 4205.05 | 4810.39 | 4141.68 | 4278.83 |
| dom/create-elements | 2000 | 16.42 | 16.02 | 15.74 | — |
| dom/set-attributes | 6000 | 14.65 | 13.00 | 11.50 | — |
| dom/read-attributes | 3000 | 14.05 | 14.18 | 13.64 | — |
| dom/modify-text | 2000 | 14.08 | 15.87 | 13.29 | — |
| mixed/csv-parse | 11000 | 28.77 | 41.31 | 33.69 | 26.24 |
| mixed/text-search | 40000 | 8.26 | 7.47 | 8.37 | 4.28 |
| mixed/fibonacci | 10000 | 10.64 | 2.86 | 2.85 | 3.02 |
| mixed/matrix-multiply | 125000 | 1.17 | 0.52 | 0.38 | 0.31 |
| mixed/sieve | 200000 | 6.16 | 2.89 | 2.65 | 1.70 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.30x slower | 1.42x slower | 1.04x slower |
| string/concat-long | 1.15x slower | 1.39x slower | 1.08x faster |
| string/indexOf | 1.84x faster | 1.52x faster | 1.72x faster |
| string/includes | 1.85x faster | 1.49x faster | 1.61x faster |
| string/split | 1.20x faster | 1.13x faster | 1.68x faster |
| string/replace | 1.38x faster | 1.26x faster | 2.25x faster |
| string/case-convert | 1.46x slower | 1.62x slower | 1.42x slower |
| string/substring | 1.53x faster | 1.33x faster | 2.12x faster |
| string/trim | 1.64x slower | 1.45x slower | 1.19x faster |
| string/startsWith-endsWith | 1.99x faster | 2.85x faster | 5.18x faster |
| array/push-pop | 2.96x faster | 14.60x faster | 15.02x faster |
| array/sort-i32 | 1.10x slower | 1.05x slower | 1.07x faster |
| array/map-filter | 1.43x faster | 2.03x faster | 2.69x faster |
| array/reduce | 4.80x faster | 13.25x faster | 13.46x faster |
| array/indexOf | 1.14x slower | 1.02x faster | 1.02x slower |
| array/slice | 1.37x slower | 4.06x faster | 4.60x faster |
| array/reverse | 1.82x faster | 1.52x faster | 1.36x faster |
| array/forEach | 2.67x faster | 3.14x faster | 3.19x faster |
| array/find | 1.59x slower | 1.00x slower | 1.33x faster |
| dom/create-elements | 1.02x faster | 1.04x faster | — |
| dom/set-attributes | 1.13x faster | 1.27x faster | — |
| dom/read-attributes | 1.01x slower | 1.03x faster | — |
| dom/modify-text | 1.13x slower | 1.06x faster | — |
| mixed/csv-parse | 1.44x slower | 1.17x slower | 1.10x faster |
| mixed/text-search | 1.11x faster | 1.01x slower | 1.93x faster |
| mixed/fibonacci | 3.72x faster | 3.73x faster | 3.52x faster |
| mixed/matrix-multiply | 2.24x faster | 3.05x faster | 3.72x faster |
| mixed/sieve | 2.13x faster | 2.32x faster | 3.62x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.0KB | 38.7KB |
| string/concat-long | 1.3KB | 9.6KB | 42.7KB |
| string/indexOf | 593B | 6.9KB | 38.7KB |
| string/includes | 602B | 6.9KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 162.7KB |
| string/replace | 49.5KB | 88.5KB | 130.7KB |
| string/case-convert | 50.9KB | 94.8KB | 130.7KB |
| string/substring | 438B | 6.2KB | 38.7KB |
| string/trim | 39.3KB | 77.5KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.6KB | 114.7KB |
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
| string/concat-short | 299.6ms | 76.74ms | 93.34ms | 4430.5ms | 74.10ms | 61.55ms |
| string/concat-long | 159.8ms | 37.84ms | 134.3ms | 277.6ms | 120.9ms | 71.96ms |
| string/indexOf | 96.28ms | 34.76ms | 106.5ms | 242.0ms | 127.0ms | 69.51ms |
| string/includes | 99.60ms | 30.63ms | 108.6ms | 239.8ms | 102.4ms | 66.55ms |
| string/split | 401.4ms | 1609.6ms | 348.6ms | 1574.0ms | 307.9ms | 7122.2ms |
| string/replace | 304.5ms | 1469.8ms | 312.0ms | 1439.7ms | 299.1ms | 10757.6ms |
| string/case-convert | 217.1ms | 6255.2ms | 232.1ms | 1392.1ms | 249.0ms | 1537.7ms |
| string/substring | 78.95ms | 38.47ms | 104.6ms | 196.7ms | 97.78ms | 58.21ms |
| string/trim | 167.7ms | 5943.3ms | 186.9ms | 1262.4ms | 181.4ms | 2970.2ms |
| string/startsWith-endsWith | 166.2ms | 2708.8ms | 188.7ms | 1266.3ms | 174.0ms | 7319.2ms |
| array/push-pop | 34.95ms | 20.34ms | 25.33ms | 67.49ms | 23.30ms | 15.86ms |
| array/sort-i32 | 50.92ms | 18.29ms | 42.02ms | 90.92ms | 37.66ms | 25.55ms |
| array/map-filter | 45.65ms | 23.03ms | 45.57ms | 87.43ms | 38.28ms | 23.62ms |
| array/reduce | 28.34ms | 22.92ms | 27.42ms | 69.16ms | 28.75ms | 18.50ms |
| array/indexOf | 37.97ms | 14.40ms | 28.73ms | 65.82ms | 29.85ms | 16.75ms |
| array/slice | 30.78ms | 19.78ms | 31.80ms | 151.4ms | 34.49ms | 45.21ms |
| array/reverse | 27.27ms | 13.80ms | 30.07ms | 69.59ms | 25.39ms | 15.26ms |
| array/forEach | 30.68ms | 18.35ms | 27.20ms | 69.92ms | 29.59ms | 14.23ms |
| array/find | 45.78ms | 87.36ms | 46.98ms | 259.3ms | 44.99ms | 121.0ms |
| dom/create-elements | 384.7ms | 2647.3ms | 93.53ms | 14.00ms | — | — |
| dom/set-attributes | 260.2ms | 2574.3ms | 101.4ms | 16.61ms | — | — |
| dom/read-attributes | 98.13ms | 1292.8ms | 91.90ms | 18.84ms | — | — |
| dom/modify-text | 83.37ms | 1280.3ms | 88.50ms | 16.12ms | — | — |
| mixed/csv-parse | 337.1ms | 1511.6ms | 354.1ms | 1727.3ms | 341.2ms | 1489.6ms |
| mixed/text-search | 226.6ms | 2731.9ms | 269.5ms | 1296.8ms | 265.5ms | 6626.1ms |
| mixed/fibonacci | 71.71ms | 17.08ms | 57.29ms | 54.70ms | 57.02ms | 15.38ms |
| mixed/matrix-multiply | 61.29ms | 25.07ms | 54.88ms | 198.6ms | 49.54ms | 44.53ms |
| mixed/sieve | 56.35ms | 29.77ms | 54.50ms | 195.4ms | 58.42ms | 57.53ms |
