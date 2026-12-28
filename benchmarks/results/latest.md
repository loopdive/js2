# js2wasm Benchmark Results

Date: 2026-12-28
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.026ms | 0.134ms | 0.044ms | 0.025ms | native |
| string/concat-long | 0.003ms | 0.003ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.015ms | 0.007ms | 0.011ms | 0.009ms | gc-native |
| string/includes | 0.015ms | 0.007ms | 0.011ms | 0.010ms | gc-native |
| string/split | 0.330ms | 0.254ms | 0.325ms | 0.225ms | native |
| string/replace | 0.077ms | 0.049ms | 0.071ms | 0.048ms | native |
| string/case-convert | 0.045ms | 0.063ms | 0.076ms | 0.072ms | js |
| string/substring | 0.082ms | 0.046ms | 0.070ms | 0.051ms | gc-native |
| string/trim | 0.135ms | 0.173ms | 0.193ms | 0.109ms | native |
| string/startsWith-endsWith | 0.321ms | 0.200ms | 0.141ms | 0.090ms | native |
| array/push-pop | 1.38ms | 0.477ms | 0.063ms | 0.063ms | linear-memory |
| array/sort-i32 | 0.657ms | 0.596ms | 0.528ms | 0.462ms | native |
| array/map-filter | 0.109ms | 0.056ms | 0.043ms | 0.032ms | native |
| array/reduce | 1.97ms | 0.502ms | 0.145ms | 0.146ms | linear-memory |
| array/indexOf | 3.46ms | 4.39ms | 3.11ms | 2.76ms | native |
| array/slice | 0.032ms | 0.014ms | 0.008ms | 0.008ms | native |
| array/reverse | 6.86ms | 2.91ms | 3.83ms | 4.38ms | gc-native |
| array/forEach | 0.044ms | 0.017ms | 0.015ms | 0.014ms | native |
| array/find | 0.214ms | 0.300ms | 0.182ms | 0.182ms | linear-memory |
| dom/create-elements | 0.031ms | 1.76ms | 1.90ms | — | js |
| dom/set-attributes | 0.086ms | 5.25ms | 7.46ms | — | js |
| dom/read-attributes | 0.047ms | 2.67ms | 3.21ms | — | js |
| dom/modify-text | 0.024ms | 1.82ms | 1.74ms | — | js |
| mixed/csv-parse | 0.368ms | 0.436ms | 0.497ms | 0.396ms | js |
| mixed/text-search | 0.316ms | 1.25ms | 0.410ms | 0.241ms | native |
| mixed/fibonacci | 0.097ms | 0.030ms | 0.030ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.148ms | 0.055ms | 0.041ms | 0.038ms | native |
| mixed/sieve | 1.45ms | 0.646ms | 0.523ms | 0.225ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.61 | 13.44 | 4.40 | 2.47 |
| string/concat-long | 1000 | 3.24 | 3.20 | 4.82 | 2.70 |
| string/indexOf | 1000 | 14.81 | 7.33 | 11.12 | 9.42 |
| string/includes | 1000 | 14.57 | 7.45 | 11.10 | 9.95 |
| string/split | 10000 | 33.03 | 25.36 | 32.49 | 22.51 |
| string/replace | 1000 | 76.58 | 48.53 | 70.75 | 48.15 |
| string/case-convert | 2000 | 22.54 | 31.70 | 38.13 | 35.85 |
| string/substring | 10000 | 8.15 | 4.65 | 7.04 | 5.11 |
| string/trim | 10000 | 13.47 | 17.32 | 19.30 | 10.91 |
| string/startsWith-endsWith | 20000 | 16.04 | 10.02 | 7.07 | 4.51 |
| array/map-filter | 30000 | 3.63 | 1.87 | 1.45 | 1.06 |
| array/indexOf | 1000 | 3464.21 | 4387.74 | 3114.35 | 2762.63 |
| dom/create-elements | 2000 | 15.34 | 882.06 | 947.89 | — |
| dom/set-attributes | 6000 | 14.29 | 874.62 | 1242.88 | — |
| dom/read-attributes | 3000 | 15.66 | 888.35 | 1069.14 | — |
| dom/modify-text | 2000 | 12.04 | 912.42 | 872.49 | — |
| mixed/csv-parse | 11000 | 33.42 | 39.64 | 45.16 | 35.97 |
| mixed/text-search | 40000 | 7.90 | 31.25 | 10.25 | 6.04 |
| mixed/fibonacci | 10000 | 9.72 | 3.00 | 3.00 | 3.00 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.44 | 0.33 | 0.30 |
| mixed/sieve | 200000 | 7.26 | 3.23 | 2.62 | 1.13 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 5.14x slower | 1.69x slower | 1.06x faster |
| string/concat-long | 1.01x faster | 1.49x slower | 1.20x faster |
| string/indexOf | 2.02x faster | 1.33x faster | 1.57x faster |
| string/includes | 1.96x faster | 1.31x faster | 1.46x faster |
| string/split | 1.30x faster | 1.02x faster | 1.47x faster |
| string/replace | 1.58x faster | 1.08x faster | 1.59x faster |
| string/case-convert | 1.41x slower | 1.69x slower | 1.59x slower |
| string/substring | 1.75x faster | 1.16x faster | 1.60x faster |
| string/trim | 1.29x slower | 1.43x slower | 1.23x faster |
| string/startsWith-endsWith | 1.60x faster | 2.27x faster | 3.56x faster |
| array/push-pop | 2.90x faster | 21.79x faster | 21.79x faster |
| array/sort-i32 | 1.10x faster | 1.24x faster | 1.42x faster |
| array/map-filter | 1.94x faster | 2.51x faster | 3.41x faster |
| array/reduce | 3.92x faster | 13.53x faster | 13.51x faster |
| array/indexOf | 1.27x slower | 1.11x faster | 1.25x faster |
| array/slice | 2.24x faster | 3.95x faster | 3.98x faster |
| array/reverse | 2.35x faster | 1.79x faster | 1.57x faster |
| array/forEach | 2.65x faster | 3.04x faster | 3.07x faster |
| array/find | 1.40x slower | 1.18x faster | 1.18x faster |
| dom/create-elements | 57.51x slower | 61.81x slower | — |
| dom/set-attributes | 61.22x slower | 87.00x slower | — |
| dom/read-attributes | 56.74x slower | 68.29x slower | — |
| dom/modify-text | 75.76x slower | 72.45x slower | — |
| mixed/csv-parse | 1.19x slower | 1.35x slower | 1.08x slower |
| mixed/text-search | 3.96x slower | 1.30x slower | 1.31x faster |
| mixed/fibonacci | 3.24x faster | 3.24x faster | 3.24x faster |
| mixed/matrix-multiply | 2.72x faster | 3.60x faster | 3.93x faster |
| mixed/sieve | 2.25x faster | 2.78x faster | 6.45x faster |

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
| array/slice | 222B | 3.8KB | 38.7KB |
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
| string/concat-short | 327.1ms | 93.73ms | 103.2ms | 662.4ms | 82.44ms | 65.31ms |
| string/concat-long | 187.2ms | 41.84ms | 145.3ms | 308.7ms | 129.2ms | 85.80ms |
| string/indexOf | 113.3ms | 40.66ms | 120.0ms | 274.2ms | 120.1ms | 75.22ms |
| string/includes | 97.55ms | 35.08ms | 106.9ms | 269.4ms | 102.0ms | 70.94ms |
| string/split | 401.2ms | 3559.8ms | 357.9ms | 1690.1ms | 315.0ms | 8977.3ms |
| string/replace | 353.1ms | 8653.2ms | 360.8ms | 1617.5ms | 330.3ms | 3513.2ms |
| string/case-convert | 234.5ms | 8759.7ms | 250.7ms | 1551.8ms | 235.3ms | 3807.1ms |
| string/substring | 102.4ms | 33.11ms | 106.5ms | 224.5ms | 103.6ms | 69.49ms |
| string/trim | 189.0ms | 3451.9ms | 252.0ms | 1392.7ms | 218.2ms | 8859.8ms |
| string/startsWith-endsWith | 214.0ms | 3453.6ms | 225.7ms | 1401.7ms | 216.5ms | 3525.0ms |
| array/push-pop | 39.00ms | 25.07ms | 27.57ms | 92.57ms | 27.13ms | 22.95ms |
| array/sort-i32 | 61.25ms | 27.10ms | 50.68ms | 122.2ms | 44.35ms | 30.65ms |
| array/map-filter | 53.70ms | 34.49ms | 44.34ms | 112.4ms | 45.00ms | 29.77ms |
| array/reduce | 38.55ms | 26.33ms | 32.69ms | 92.25ms | 33.95ms | 22.10ms |
| array/indexOf | 41.66ms | 20.90ms | 35.78ms | 96.07ms | 35.21ms | 22.96ms |
| array/slice | 33.95ms | 23.82ms | 40.21ms | 196.1ms | 35.32ms | 42.28ms |
| array/reverse | 37.75ms | 21.96ms | 32.54ms | 103.3ms | 33.10ms | 23.15ms |
| array/forEach | 34.37ms | 20.65ms | 33.10ms | 98.36ms | 33.09ms | 21.83ms |
| array/find | 51.41ms | 109.4ms | 50.77ms | 305.4ms | 48.88ms | 140.3ms |
| dom/create-elements | 3040.7ms | 722.3ms | 2453.4ms | 14948.4ms | — | — |
| dom/set-attributes | 2416.8ms | 741.2ms | 2245.7ms | 9965.9ms | — | — |
| dom/read-attributes | 2229.0ms | 764.1ms | 2016.4ms | 14987.2ms | — | — |
| dom/modify-text | 2654.3ms | 744.6ms | 2281.0ms | 9790.4ms | — | — |
| mixed/csv-parse | 411.6ms | 9089.7ms | 414.6ms | 1962.8ms | 433.4ms | 3570.2ms |
| mixed/text-search | 283.0ms | 14323.1ms | 358.3ms | 1509.2ms | 316.8ms | 9285.7ms |
| mixed/fibonacci | 80.72ms | 25.40ms | 62.67ms | 89.93ms | 65.57ms | 21.83ms |
| mixed/matrix-multiply | 66.21ms | 30.77ms | 63.09ms | 239.7ms | 55.35ms | 57.71ms |
| mixed/sieve | 62.38ms | 42.94ms | 59.65ms | 232.7ms | 66.39ms | 57.22ms |
