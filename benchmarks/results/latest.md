# js2wasm Benchmark Results

Date: 2026-12-31
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.028ms | 0.173ms | 0.056ms | 0.029ms | js |
| string/concat-long | 0.004ms | 0.004ms | 0.006ms | 0.003ms | native |
| string/indexOf | 0.019ms | 0.009ms | 0.012ms | 0.009ms | native |
| string/includes | 0.019ms | 0.009ms | 0.012ms | 0.010ms | gc-native |
| string/split | 0.424ms | 0.301ms | 0.375ms | 0.239ms | native |
| string/replace | 0.111ms | 0.059ms | 0.078ms | 0.050ms | native |
| string/case-convert | 0.056ms | 0.076ms | 0.091ms | 0.080ms | js |
| string/substring | 0.098ms | 0.055ms | 0.092ms | 0.060ms | gc-native |
| string/trim | 0.170ms | 0.198ms | 0.236ms | 0.135ms | native |
| string/startsWith-endsWith | 0.401ms | 0.240ms | 0.189ms | 0.105ms | native |
| array/push-pop | 1.48ms | 0.510ms | 0.079ms | 0.079ms | native |
| array/sort-i32 | 0.792ms | 0.693ms | 0.613ms | 0.574ms | native |
| array/map-filter | 0.131ms | 0.072ms | 0.053ms | 0.039ms | native |
| array/reduce | 2.25ms | 0.541ms | 0.174ms | 0.175ms | linear-memory |
| array/indexOf | 3.94ms | 5.08ms | 3.52ms | 3.33ms | native |
| array/slice | 0.025ms | 0.028ms | 0.011ms | 0.010ms | native |
| array/reverse | 7.83ms | 3.34ms | 5.07ms | 5.30ms | gc-native |
| array/forEach | 0.048ms | 0.021ms | 0.017ms | 0.017ms | native |
| array/find | 0.254ms | 0.363ms | 0.213ms | 0.209ms | native |
| dom/create-elements | 0.036ms | 0.035ms | 0.035ms | — | gc-native |
| dom/set-attributes | 0.107ms | 0.096ms | 0.095ms | — | linear-memory |
| dom/read-attributes | 0.056ms | 0.064ms | 0.064ms | — | js |
| dom/modify-text | 0.030ms | 0.032ms | 0.030ms | — | js |
| mixed/csv-parse | 0.491ms | 0.508ms | 0.608ms | 0.446ms | native |
| mixed/text-search | 0.390ms | 0.368ms | 0.465ms | 0.226ms | native |
| mixed/fibonacci | 0.122ms | 0.034ms | 0.034ms | 0.037ms | gc-native |
| mixed/matrix-multiply | 0.161ms | 0.066ms | 0.049ms | 0.043ms | native |
| mixed/sieve | 1.64ms | 0.758ms | 0.663ms | 0.235ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.84 | 17.31 | 5.59 | 2.85 |
| string/concat-long | 1000 | 3.72 | 3.87 | 6.11 | 3.28 |
| string/indexOf | 1000 | 19.15 | 8.95 | 11.82 | 8.87 |
| string/includes | 1000 | 19.22 | 9.13 | 11.59 | 9.62 |
| string/split | 10000 | 42.37 | 30.09 | 37.48 | 23.91 |
| string/replace | 1000 | 110.59 | 59.43 | 77.62 | 50.40 |
| string/case-convert | 2000 | 27.84 | 38.15 | 45.48 | 39.96 |
| string/substring | 10000 | 9.85 | 5.49 | 9.23 | 6.01 |
| string/trim | 10000 | 17.02 | 19.79 | 23.63 | 13.49 |
| string/startsWith-endsWith | 20000 | 20.07 | 12.00 | 9.46 | 5.25 |
| array/map-filter | 30000 | 4.37 | 2.39 | 1.76 | 1.29 |
| array/indexOf | 1000 | 3944.02 | 5082.95 | 3524.74 | 3332.29 |
| dom/create-elements | 2000 | 18.17 | 17.41 | 17.58 | — |
| dom/set-attributes | 6000 | 17.75 | 15.97 | 15.78 | — |
| dom/read-attributes | 3000 | 18.70 | 21.46 | 21.42 | — |
| dom/modify-text | 2000 | 14.82 | 15.82 | 15.08 | — |
| mixed/csv-parse | 11000 | 44.63 | 46.14 | 55.23 | 40.59 |
| mixed/text-search | 40000 | 9.76 | 9.20 | 11.63 | 5.64 |
| mixed/fibonacci | 10000 | 12.17 | 3.42 | 3.42 | 3.73 |
| mixed/matrix-multiply | 125000 | 1.29 | 0.53 | 0.40 | 0.35 |
| mixed/sieve | 200000 | 8.21 | 3.79 | 3.31 | 1.18 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 6.09x slower | 1.97x slower | 1.00x slower |
| string/concat-long | 1.04x slower | 1.64x slower | 1.13x faster |
| string/indexOf | 2.14x faster | 1.62x faster | 2.16x faster |
| string/includes | 2.11x faster | 1.66x faster | 2.00x faster |
| string/split | 1.41x faster | 1.13x faster | 1.77x faster |
| string/replace | 1.86x faster | 1.42x faster | 2.19x faster |
| string/case-convert | 1.37x slower | 1.63x slower | 1.44x slower |
| string/substring | 1.79x faster | 1.07x faster | 1.64x faster |
| string/trim | 1.16x slower | 1.39x slower | 1.26x faster |
| string/startsWith-endsWith | 1.67x faster | 2.12x faster | 3.82x faster |
| array/push-pop | 2.91x faster | 18.68x faster | 18.77x faster |
| array/sort-i32 | 1.14x faster | 1.29x faster | 1.38x faster |
| array/map-filter | 1.83x faster | 2.48x faster | 3.38x faster |
| array/reduce | 4.16x faster | 12.94x faster | 12.87x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.18x faster |
| array/slice | 1.10x slower | 2.34x faster | 2.55x faster |
| array/reverse | 2.34x faster | 1.54x faster | 1.48x faster |
| array/forEach | 2.32x faster | 2.91x faster | 2.91x faster |
| array/find | 1.43x slower | 1.19x faster | 1.21x faster |
| dom/create-elements | 1.04x faster | 1.03x faster | — |
| dom/set-attributes | 1.11x faster | 1.12x faster | — |
| dom/read-attributes | 1.15x slower | 1.15x slower | — |
| dom/modify-text | 1.07x slower | 1.02x slower | — |
| mixed/csv-parse | 1.03x slower | 1.24x slower | 1.10x faster |
| mixed/text-search | 1.06x faster | 1.19x slower | 1.73x faster |
| mixed/fibonacci | 3.56x faster | 3.56x faster | 3.27x faster |
| mixed/matrix-multiply | 2.43x faster | 3.26x faster | 3.72x faster |
| mixed/sieve | 2.17x faster | 2.48x faster | 6.99x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.5KB | 38.7KB |
| string/concat-long | 1.3KB | 9.7KB | 42.7KB |
| string/indexOf | 593B | 6.2KB | 38.7KB |
| string/includes | 602B | 6.2KB | 38.7KB |
| string/split | 49.5KB | 101.3KB | 158.7KB |
| string/replace | 49.0KB | 84.6KB | 130.7KB |
| string/case-convert | 50.5KB | 90.7KB | 126.7KB |
| string/substring | 438B | 5.8KB | 38.7KB |
| string/trim | 39.0KB | 73.8KB | 110.7KB |
| string/startsWith-endsWith | 40.3KB | 74.5KB | 110.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.6KB | 38.6KB |
| array/map-filter | 625B | 1.5KB | 34.6KB |
| array/reduce | 154B | 481B | 34.6KB |
| array/indexOf | 220B | 559B | 34.6KB |
| array/slice | 222B | 4.0KB | 38.7KB |
| array/reverse | 216B | 580B | 34.6KB |
| array/forEach | 154B | 480B | 34.6KB |
| array/find | 4.1KB | 1.1KB | 42.6KB |
| dom/create-elements | 6.5KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.6KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 57.8KB | 125.6KB | 190.7KB |
| mixed/text-search | 46.6KB | 91.4KB | 142.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.5KB | 42.7KB |
| mixed/sieve | 453B | 5.1KB | 42.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 465.0ms | 102.5ms | 182.5ms | 2440.8ms | 118.0ms | 77.95ms |
| string/concat-long | 254.5ms | 58.02ms | 223.7ms | 418.2ms | 196.9ms | 97.42ms |
| string/indexOf | 177.3ms | 49.76ms | 180.0ms | 349.1ms | 184.9ms | 96.26ms |
| string/includes | 130.1ms | 43.38ms | 151.2ms | 354.5ms | 176.6ms | 97.75ms |
| string/split | 576.7ms | 7282.1ms | 666.2ms | 2277.4ms | 598.9ms | 7105.6ms |
| string/replace | 454.2ms | 7030.1ms | 559.3ms | 2088.2ms | 525.7ms | 7164.8ms |
| string/case-convert | 325.4ms | 10594.1ms | 417.1ms | 1992.3ms | 443.5ms | 2409.3ms |
| string/substring | 114.6ms | 52.49ms | 154.5ms | 264.1ms | 131.1ms | 76.70ms |
| string/trim | 251.4ms | 7123.7ms | 377.4ms | 1810.2ms | 369.8ms | 6922.2ms |
| string/startsWith-endsWith | 297.4ms | 4181.7ms | 362.2ms | 1825.4ms | 386.5ms | 4761.9ms |
| array/push-pop | 40.22ms | 31.49ms | 37.91ms | 111.1ms | 38.43ms | 27.75ms |
| array/sort-i32 | 74.28ms | 32.03ms | 58.53ms | 153.5ms | 49.58ms | 36.21ms |
| array/map-filter | 61.00ms | 34.62ms | 60.68ms | 141.1ms | 52.85ms | 42.32ms |
| array/reduce | 37.28ms | 31.01ms | 42.29ms | 106.0ms | 38.81ms | 27.07ms |
| array/indexOf | 62.72ms | 26.34ms | 40.01ms | 110.8ms | 41.31ms | 37.23ms |
| array/slice | 38.88ms | 26.84ms | 44.15ms | 243.8ms | 43.34ms | 58.42ms |
| array/reverse | 39.61ms | 28.78ms | 35.91ms | 115.2ms | 36.64ms | 30.23ms |
| array/forEach | 39.24ms | 26.03ms | 36.31ms | 109.8ms | 38.12ms | 27.10ms |
| array/find | 57.53ms | 142.2ms | 73.70ms | 351.9ms | 88.81ms | 174.3ms |
| dom/create-elements | 563.6ms | 3908.3ms | 170.0ms | 24.12ms | — | — |
| dom/set-attributes | 358.6ms | 3931.9ms | 138.6ms | 23.00ms | — | — |
| dom/read-attributes | 135.8ms | 4046.4ms | 157.2ms | 26.08ms | — | — |
| dom/modify-text | 119.6ms | 6881.1ms | 137.9ms | 23.64ms | — | — |
| mixed/csv-parse | 542.6ms | 4629.5ms | 675.5ms | 2437.4ms | 618.8ms | 4332.8ms |
| mixed/text-search | 339.3ms | 10505.0ms | 505.7ms | 1839.1ms | 476.1ms | 4197.6ms |
| mixed/fibonacci | 101.6ms | 23.92ms | 85.45ms | 97.61ms | 83.54ms | 20.46ms |
| mixed/matrix-multiply | 92.36ms | 34.09ms | 77.63ms | 312.5ms | 71.82ms | 70.07ms |
| mixed/sieve | 83.99ms | 51.56ms | 77.71ms | 310.9ms | 82.72ms | 67.32ms |
