# js2wasm Benchmark Results

Date: 2026-12-28
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.024ms | 0.136ms | 0.044ms | 0.025ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.015ms | 0.007ms | 0.011ms | 0.009ms | gc-native |
| string/includes | 0.015ms | 0.007ms | 0.011ms | 0.010ms | gc-native |
| string/split | 0.330ms | 0.265ms | 0.319ms | 0.224ms | native |
| string/replace | 0.074ms | 0.049ms | 0.071ms | 0.048ms | native |
| string/case-convert | 0.046ms | 0.064ms | 0.076ms | 0.071ms | js |
| string/substring | 0.081ms | 0.046ms | 0.070ms | 0.052ms | gc-native |
| string/trim | 0.134ms | 0.172ms | 0.190ms | 0.109ms | native |
| string/startsWith-endsWith | 0.321ms | 0.200ms | 0.147ms | 0.090ms | native |
| array/push-pop | 1.36ms | 0.475ms | 0.063ms | 0.063ms | linear-memory |
| array/sort-i32 | 0.656ms | 0.596ms | 0.528ms | 0.461ms | native |
| array/map-filter | 0.113ms | 0.056ms | 0.043ms | 0.032ms | native |
| array/reduce | 1.97ms | 0.496ms | 0.145ms | 0.146ms | linear-memory |
| array/indexOf | 3.46ms | 4.39ms | 3.11ms | 2.77ms | native |
| array/slice | 0.032ms | 0.014ms | 0.008ms | 0.007ms | native |
| array/reverse | 6.86ms | 2.92ms | 3.82ms | 4.38ms | gc-native |
| array/forEach | 0.044ms | 0.017ms | 0.015ms | 0.014ms | native |
| array/find | 0.213ms | 0.300ms | 0.181ms | 0.182ms | linear-memory |
| dom/create-elements | 0.032ms | 1.77ms | 1.88ms | — | js |
| dom/set-attributes | 0.088ms | 5.28ms | 6.32ms | — | js |
| dom/read-attributes | 0.047ms | 2.61ms | 2.76ms | — | js |
| dom/modify-text | 0.024ms | 1.75ms | 1.76ms | — | js |
| mixed/csv-parse | 0.987ms | 0.453ms | 0.505ms | 0.400ms | native |
| mixed/text-search | 0.314ms | 1.21ms | 0.409ms | 0.241ms | native |
| mixed/fibonacci | 0.098ms | 0.030ms | 0.030ms | 0.030ms | gc-native |
| mixed/matrix-multiply | 0.148ms | 0.055ms | 0.042ms | 0.038ms | native |
| mixed/sieve | 1.46ms | 0.642ms | 0.513ms | 0.226ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.42 | 13.59 | 4.42 | 2.47 |
| string/concat-long | 1000 | 3.15 | 3.17 | 5.19 | 2.66 |
| string/indexOf | 1000 | 14.80 | 7.34 | 11.24 | 9.42 |
| string/includes | 1000 | 14.59 | 7.44 | 11.33 | 9.95 |
| string/split | 10000 | 33.00 | 26.50 | 31.87 | 22.45 |
| string/replace | 1000 | 73.89 | 49.30 | 71.41 | 48.10 |
| string/case-convert | 2000 | 22.78 | 31.94 | 38.02 | 35.63 |
| string/substring | 10000 | 8.13 | 4.65 | 7.04 | 5.22 |
| string/trim | 10000 | 13.41 | 17.22 | 19.05 | 10.86 |
| string/startsWith-endsWith | 20000 | 16.03 | 9.99 | 7.37 | 4.51 |
| array/map-filter | 30000 | 3.78 | 1.87 | 1.45 | 1.06 |
| array/indexOf | 1000 | 3464.87 | 4385.03 | 3114.89 | 2765.02 |
| dom/create-elements | 2000 | 15.83 | 887.35 | 939.54 | — |
| dom/set-attributes | 6000 | 14.69 | 879.41 | 1053.70 | — |
| dom/read-attributes | 3000 | 15.76 | 870.93 | 921.49 | — |
| dom/modify-text | 2000 | 11.97 | 875.26 | 880.87 | — |
| mixed/csv-parse | 11000 | 89.69 | 41.19 | 45.89 | 36.35 |
| mixed/text-search | 40000 | 7.84 | 30.35 | 10.22 | 6.03 |
| mixed/fibonacci | 10000 | 9.77 | 3.00 | 3.00 | 3.00 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.44 | 0.34 | 0.30 |
| mixed/sieve | 200000 | 7.31 | 3.21 | 2.57 | 1.13 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 5.62x slower | 1.83x slower | 1.02x slower |
| string/concat-long | 1.00x slower | 1.65x slower | 1.19x faster |
| string/indexOf | 2.02x faster | 1.32x faster | 1.57x faster |
| string/includes | 1.96x faster | 1.29x faster | 1.47x faster |
| string/split | 1.25x faster | 1.04x faster | 1.47x faster |
| string/replace | 1.50x faster | 1.03x faster | 1.54x faster |
| string/case-convert | 1.40x slower | 1.67x slower | 1.56x slower |
| string/substring | 1.75x faster | 1.15x faster | 1.56x faster |
| string/trim | 1.28x slower | 1.42x slower | 1.23x faster |
| string/startsWith-endsWith | 1.60x faster | 2.18x faster | 3.56x faster |
| array/push-pop | 2.86x faster | 21.75x faster | 21.50x faster |
| array/sort-i32 | 1.10x faster | 1.24x faster | 1.42x faster |
| array/map-filter | 2.02x faster | 2.61x faster | 3.55x faster |
| array/reduce | 3.97x faster | 13.60x faster | 13.54x faster |
| array/indexOf | 1.27x slower | 1.11x faster | 1.25x faster |
| array/slice | 2.23x faster | 3.90x faster | 4.30x faster |
| array/reverse | 2.35x faster | 1.80x faster | 1.57x faster |
| array/forEach | 2.63x faster | 3.03x faster | 3.06x faster |
| array/find | 1.41x slower | 1.18x faster | 1.17x faster |
| dom/create-elements | 56.04x slower | 59.34x slower | — |
| dom/set-attributes | 59.88x slower | 71.75x slower | — |
| dom/read-attributes | 55.26x slower | 58.47x slower | — |
| dom/modify-text | 73.10x slower | 73.57x slower | — |
| mixed/csv-parse | 2.18x faster | 1.95x faster | 2.47x faster |
| mixed/text-search | 3.87x slower | 1.30x slower | 1.30x faster |
| mixed/fibonacci | 3.26x faster | 3.26x faster | 3.26x faster |
| mixed/matrix-multiply | 2.71x faster | 3.54x faster | 3.91x faster |
| mixed/sieve | 2.28x faster | 2.85x faster | 6.48x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.6KB | 38.7KB |
| string/concat-long | 1.3KB | 9.2KB | 42.7KB |
| string/indexOf | 593B | 6.7KB | 38.7KB |
| string/includes | 602B | 6.7KB | 38.7KB |
| string/split | 50.0KB | 103.4KB | 150.7KB |
| string/replace | 49.6KB | 88.2KB | 130.7KB |
| string/case-convert | 50.9KB | 94.2KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.1KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.2KB | 114.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 38.6KB |
| array/map-filter | 625B | 1.4KB | 34.6KB |
| array/reduce | 154B | 481B | 34.6KB |
| array/indexOf | 220B | 559B | 34.6KB |
| array/slice | 222B | 3.8KB | 34.7KB |
| array/reverse | 216B | 572B | 34.6KB |
| array/forEach | 154B | 480B | 34.6KB |
| array/find | 4.1KB | 1.1KB | 42.6KB |
| dom/create-elements | 198.0KB | 263.1KB | — |
| dom/set-attributes | 199.2KB | 264.7KB | — |
| dom/read-attributes | 202.6KB | 268.7KB | — |
| dom/modify-text | 200.7KB | 266.3KB | — |
| mixed/csv-parse | 61.7KB | 136.7KB | 182.7KB |
| mixed/text-search | 50.6KB | 102.1KB | 146.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 42.7KB |
| mixed/sieve | 453B | 4.9KB | 42.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 333.3ms | 94.66ms | 107.3ms | 611.6ms | 83.66ms | 69.00ms |
| string/concat-long | 175.0ms | 43.58ms | 145.8ms | 307.9ms | 137.4ms | 71.59ms |
| string/indexOf | 108.9ms | 40.43ms | 114.8ms | 270.1ms | 114.8ms | 76.72ms |
| string/includes | 103.0ms | 35.14ms | 102.7ms | 262.6ms | 102.3ms | 76.39ms |
| string/split | 407.8ms | 15712.9ms | 356.2ms | 1674.7ms | 319.3ms | 1685.6ms |
| string/replace | 348.7ms | 14638.5ms | 353.7ms | 1618.9ms | 319.7ms | 14531.8ms |
| string/case-convert | 236.1ms | 8618.3ms | 240.1ms | 1521.1ms | 274.8ms | 14860.2ms |
| string/substring | 87.82ms | 32.17ms | 109.6ms | 231.3ms | 114.0ms | 66.01ms |
| string/trim | 187.3ms | 9154.0ms | 208.4ms | 1405.2ms | 193.1ms | 1674.9ms |
| string/startsWith-endsWith | 176.8ms | 13872.1ms | 200.8ms | 1402.9ms | 245.9ms | 3468.2ms |
| array/push-pop | 34.07ms | 26.73ms | 26.14ms | 87.38ms | 25.29ms | 21.18ms |
| array/sort-i32 | 58.03ms | 27.29ms | 53.82ms | 126.4ms | 41.89ms | 33.00ms |
| array/map-filter | 52.02ms | 28.67ms | 42.89ms | 111.3ms | 44.51ms | 28.58ms |
| array/reduce | 32.12ms | 27.04ms | 30.71ms | 90.02ms | 32.17ms | 21.52ms |
| array/indexOf | 40.65ms | 24.30ms | 33.41ms | 94.82ms | 33.23ms | 21.54ms |
| array/slice | 34.58ms | 23.17ms | 37.47ms | 181.5ms | 37.34ms | 44.29ms |
| array/reverse | 30.85ms | 21.89ms | 30.18ms | 113.1ms | 29.53ms | 23.58ms |
| array/forEach | 34.22ms | 20.70ms | 30.85ms | 92.24ms | 34.13ms | 22.08ms |
| array/find | 45.34ms | 105.1ms | 48.72ms | 300.7ms | 47.32ms | 133.4ms |
| dom/create-elements | 2803.6ms | 733.0ms | 2285.8ms | 2183.0ms | — | — |
| dom/set-attributes | 2307.4ms | 734.7ms | 2159.6ms | 4231.2ms | — | — |
| dom/read-attributes | 2179.3ms | 747.2ms | 2029.6ms | 9850.2ms | — | — |
| dom/modify-text | 2033.7ms | 735.9ms | 2012.2ms | 4455.5ms | — | — |
| mixed/csv-parse | 385.0ms | 9147.9ms | 398.6ms | 1949.3ms | 428.1ms | 14694.2ms |
| mixed/text-search | 298.6ms | 9533.2ms | 346.1ms | 1503.5ms | 304.6ms | 3793.4ms |
| mixed/fibonacci | 82.30ms | 22.25ms | 61.45ms | 85.98ms | 62.56ms | 33.81ms |
| mixed/matrix-multiply | 67.12ms | 27.66ms | 61.01ms | 236.1ms | 55.17ms | 57.87ms |
| mixed/sieve | 66.68ms | 40.94ms | 61.14ms | 233.0ms | 67.87ms | 53.80ms |
