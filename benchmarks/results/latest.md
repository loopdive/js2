# js2wasm Benchmark Results

Date: 2027-01-01
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.031ms | 0.133ms | 0.047ms | 0.025ms | native |
| string/concat-long | 0.003ms | 0.003ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.015ms | 0.007ms | 0.010ms | 0.007ms | native |
| string/includes | 0.015ms | 0.007ms | 0.009ms | 0.008ms | gc-native |
| string/split | 0.329ms | 0.287ms | 0.275ms | 0.193ms | native |
| string/replace | 0.075ms | 0.044ms | 0.064ms | 0.038ms | native |
| string/case-convert | 0.046ms | 0.060ms | 0.072ms | 0.071ms | js |
| string/substring | 0.081ms | 0.057ms | 0.074ms | 0.050ms | native |
| string/trim | 0.134ms | 0.127ms | 0.133ms | 0.098ms | native |
| string/startsWith-endsWith | 0.321ms | 0.161ms | 0.095ms | 0.058ms | native |
| array/push-pop | 1.38ms | 0.477ms | 0.063ms | 0.064ms | linear-memory |
| array/sort-i32 | 0.657ms | 0.594ms | 0.525ms | 0.460ms | native |
| array/map-filter | 0.110ms | 0.057ms | 0.043ms | 0.031ms | native |
| array/reduce | 1.97ms | 0.498ms | 0.146ms | 0.145ms | native |
| array/indexOf | 3.46ms | 4.39ms | 3.09ms | 2.76ms | native |
| array/slice | 0.033ms | 0.015ms | 0.008ms | 0.007ms | native |
| array/reverse | 6.86ms | 2.92ms | 3.80ms | 4.39ms | gc-native |
| array/forEach | 0.044ms | 0.017ms | 0.014ms | 0.014ms | native |
| array/find | 0.215ms | 0.300ms | 0.181ms | 0.183ms | linear-memory |
| dom/create-elements | 0.033ms | 0.033ms | 0.032ms | — | linear-memory |
| dom/set-attributes | 0.088ms | 0.080ms | 0.079ms | — | linear-memory |
| dom/read-attributes | 0.048ms | 0.047ms | 0.049ms | — | gc-native |
| dom/modify-text | 0.024ms | 0.025ms | 0.026ms | — | js |
| mixed/csv-parse | 0.370ms | 0.370ms | 0.383ms | 0.272ms | native |
| mixed/text-search | 0.313ms | 0.271ms | 0.337ms | 0.155ms | native |
| mixed/fibonacci | 0.097ms | 0.030ms | 0.030ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.149ms | 0.054ms | 0.040ms | 0.037ms | native |
| mixed/sieve | 1.48ms | 0.647ms | 0.500ms | 0.208ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.11 | 13.27 | 4.66 | 2.47 |
| string/concat-long | 1000 | 3.26 | 3.16 | 4.53 | 2.56 |
| string/indexOf | 1000 | 14.79 | 7.32 | 9.68 | 7.10 |
| string/includes | 1000 | 14.58 | 7.48 | 9.12 | 7.81 |
| string/split | 10000 | 32.85 | 28.67 | 27.46 | 19.32 |
| string/replace | 1000 | 75.00 | 44.46 | 64.13 | 38.00 |
| string/case-convert | 2000 | 22.84 | 30.08 | 36.24 | 35.33 |
| string/substring | 10000 | 8.13 | 5.73 | 7.41 | 4.95 |
| string/trim | 10000 | 13.41 | 12.69 | 13.33 | 9.83 |
| string/startsWith-endsWith | 20000 | 16.04 | 8.05 | 4.77 | 2.89 |
| array/map-filter | 30000 | 3.66 | 1.89 | 1.43 | 1.03 |
| array/indexOf | 1000 | 3463.44 | 4385.38 | 3092.48 | 2763.03 |
| dom/create-elements | 2000 | 16.50 | 16.67 | 15.85 | — |
| dom/set-attributes | 6000 | 14.68 | 13.35 | 13.17 | — |
| dom/read-attributes | 3000 | 15.86 | 15.61 | 16.36 | — |
| dom/modify-text | 2000 | 11.82 | 12.56 | 12.82 | — |
| mixed/csv-parse | 11000 | 33.68 | 33.59 | 34.81 | 24.76 |
| mixed/text-search | 40000 | 7.82 | 6.78 | 8.42 | 3.87 |
| mixed/fibonacci | 10000 | 9.73 | 3.00 | 3.00 | 3.00 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.44 | 0.32 | 0.30 |
| mixed/sieve | 200000 | 7.40 | 3.23 | 2.50 | 1.04 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.26x slower | 1.50x slower | 1.26x faster |
| string/concat-long | 1.03x faster | 1.39x slower | 1.27x faster |
| string/indexOf | 2.02x faster | 1.53x faster | 2.08x faster |
| string/includes | 1.95x faster | 1.60x faster | 1.87x faster |
| string/split | 1.15x faster | 1.20x faster | 1.70x faster |
| string/replace | 1.69x faster | 1.17x faster | 1.97x faster |
| string/case-convert | 1.32x slower | 1.59x slower | 1.55x slower |
| string/substring | 1.42x faster | 1.10x faster | 1.64x faster |
| string/trim | 1.06x faster | 1.01x faster | 1.36x faster |
| string/startsWith-endsWith | 1.99x faster | 3.36x faster | 5.56x faster |
| array/push-pop | 2.90x faster | 21.88x faster | 21.75x faster |
| array/sort-i32 | 1.11x faster | 1.25x faster | 1.43x faster |
| array/map-filter | 1.94x faster | 2.55x faster | 3.55x faster |
| array/reduce | 3.95x faster | 13.49x faster | 13.57x faster |
| array/indexOf | 1.27x slower | 1.12x faster | 1.25x faster |
| array/slice | 2.24x faster | 4.01x faster | 4.45x faster |
| array/reverse | 2.35x faster | 1.80x faster | 1.56x faster |
| array/forEach | 2.64x faster | 3.07x faster | 3.08x faster |
| array/find | 1.40x slower | 1.18x faster | 1.17x faster |
| dom/create-elements | 1.01x slower | 1.04x faster | — |
| dom/set-attributes | 1.10x faster | 1.12x faster | — |
| dom/read-attributes | 1.02x faster | 1.03x slower | — |
| dom/modify-text | 1.06x slower | 1.08x slower | — |
| mixed/csv-parse | 1.00x faster | 1.03x slower | 1.36x faster |
| mixed/text-search | 1.15x faster | 1.08x slower | 2.02x faster |
| mixed/fibonacci | 3.24x faster | 3.25x faster | 3.24x faster |
| mixed/matrix-multiply | 2.73x faster | 3.70x faster | 3.99x faster |
| mixed/sieve | 2.29x faster | 2.96x faster | 7.13x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.2KB | 42.8KB |
| string/concat-long | 1.3KB | 10.6KB | 46.8KB |
| string/indexOf | 593B | 6.2KB | 42.7KB |
| string/includes | 602B | 6.2KB | 42.7KB |
| string/split | 18.6KB | 54.3KB | 102.8KB |
| string/replace | 14.0KB | 34.6KB | 82.8KB |
| string/case-convert | 22.4KB | 48.4KB | 94.8KB |
| string/substring | 616B | 6.8KB | 42.8KB |
| string/trim | 10.9KB | 32.0KB | 78.8KB |
| string/startsWith-endsWith | 12.1KB | 32.3KB | 82.8KB |
| array/push-pop | 161B | 537B | 38.7KB |
| array/sort-i32 | 4.5KB | 9.7KB | 50.7KB |
| array/map-filter | 625B | 1.6KB | 38.7KB |
| array/reduce | 154B | 604B | 38.7KB |
| array/indexOf | 220B | 686B | 38.7KB |
| array/slice | 222B | 4.6KB | 42.8KB |
| array/reverse | 4.1KB | 8.8KB | 42.7KB |
| array/forEach | 154B | 603B | 38.7KB |
| array/find | 4.1KB | 1.2KB | 46.7KB |
| dom/create-elements | 6.5KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.6KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 54.6KB | 122.2KB | 206.8KB |
| mixed/text-search | 42.7KB | 86.0KB | 142.8KB |
| mixed/fibonacci | 92B | 90B | 38.7KB |
| mixed/matrix-multiply | 941B | 6.2KB | 50.8KB |
| mixed/sieve | 447B | 5.5KB | 46.8KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 339.3ms | 83.29ms | 114.6ms | 851.2ms | 97.48ms | 71.51ms |
| string/concat-long | 183.2ms | 43.28ms | 157.7ms | 342.0ms | 137.7ms | 79.51ms |
| string/indexOf | 109.1ms | 40.75ms | 124.6ms | 268.8ms | 121.7ms | 65.97ms |
| string/includes | 95.22ms | 36.06ms | 104.5ms | 265.1ms | 107.7ms | 65.41ms |
| string/split | 250.0ms | 214.1ms | 254.3ms | 1134.3ms | 229.8ms | 3948.7ms |
| string/replace | 169.0ms | 173.1ms | 200.9ms | 726.3ms | 204.1ms | 14386.5ms |
| string/case-convert | 162.4ms | 142.0ms | 194.6ms | 898.1ms | 188.0ms | 3371.2ms |
| string/substring | 92.20ms | 36.56ms | 92.14ms | 235.7ms | 90.78ms | 65.94ms |
| string/trim | 126.9ms | 142.5ms | 161.9ms | 728.1ms | 158.7ms | 14705.2ms |
| string/startsWith-endsWith | 134.2ms | 137.5ms | 159.1ms | 708.4ms | 156.8ms | 14366.5ms |
| array/push-pop | 50.18ms | 27.99ms | 43.55ms | 107.0ms | 39.84ms | 25.22ms |
| array/sort-i32 | 92.46ms | 116.6ms | 91.42ms | 442.4ms | 73.69ms | 143.6ms |
| array/map-filter | 60.37ms | 29.82ms | 52.50ms | 123.2ms | 47.29ms | 29.57ms |
| array/reduce | 38.12ms | 25.88ms | 35.50ms | 101.3ms | 38.70ms | 23.42ms |
| array/indexOf | 41.59ms | 23.89ms | 41.07ms | 106.4ms | 38.14ms | 24.55ms |
| array/slice | 40.78ms | 41.98ms | 43.25ms | 212.8ms | 40.84ms | 48.97ms |
| array/reverse | 57.28ms | 106.2ms | 58.22ms | 414.6ms | 60.06ms | 129.9ms |
| array/forEach | 37.17ms | 21.70ms | 36.81ms | 102.6ms | 38.55ms | 23.71ms |
| array/find | 54.35ms | 108.1ms | 65.43ms | 275.9ms | 65.45ms | 132.5ms |
| dom/create-elements | 448.0ms | 13942.1ms | 112.5ms | 19.89ms | — | — |
| dom/set-attributes | 372.9ms | 14173.4ms | 101.3ms | 20.29ms | — | — |
| dom/read-attributes | 101.9ms | 3492.2ms | 107.7ms | 21.57ms | — | — |
| dom/modify-text | 94.59ms | 13977.7ms | 97.13ms | 33.01ms | — | — |
| mixed/csv-parse | 570.2ms | 269.1ms | 522.7ms | 1788.2ms | 452.6ms | 1626.2ms |
| mixed/text-search | 273.2ms | 8740.6ms | 324.0ms | 1321.0ms | 332.9ms | 3318.3ms |
| mixed/fibonacci | 82.06ms | 20.85ms | 63.02ms | 92.23ms | 65.98ms | 19.13ms |
| mixed/matrix-multiply | 82.21ms | 31.01ms | 68.27ms | 266.5ms | 63.22ms | 53.71ms |
| mixed/sieve | 76.21ms | 37.38ms | 74.76ms | 246.2ms | 74.62ms | 57.92ms |
