# js2wasm Benchmark Results

Date: 2026-12-31
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.051ms | 0.177ms | 0.054ms | 0.031ms | native |
| string/concat-long | 0.004ms | 0.005ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.018ms | 0.009ms | 0.012ms | 0.010ms | gc-native |
| string/includes | 0.018ms | 0.009ms | 0.012ms | 0.010ms | gc-native |
| string/split | 0.407ms | 0.409ms | 0.331ms | 0.223ms | native |
| string/replace | 0.108ms | 0.068ms | 0.076ms | 0.042ms | native |
| string/case-convert | 0.057ms | 0.082ms | 0.095ms | 0.081ms | js |
| string/substring | 0.100ms | 0.071ms | 0.083ms | 0.051ms | native |
| string/trim | 0.159ms | 0.217ms | 0.219ms | 0.126ms | native |
| string/startsWith-endsWith | 0.430ms | 0.242ms | 0.187ms | 0.105ms | native |
| array/push-pop | 1.46ms | 0.477ms | 0.088ms | 0.088ms | native |
| array/sort-i32 | 0.720ms | 0.612ms | 0.559ms | 0.519ms | native |
| array/map-filter | 0.147ms | 0.088ms | 0.060ms | 0.045ms | native |
| array/reduce | 2.10ms | 0.523ms | 0.203ms | 0.205ms | linear-memory |
| array/indexOf | 4.83ms | 5.52ms | 4.51ms | 4.66ms | linear-memory |
| array/slice | 0.042ms | 0.037ms | 0.006ms | 0.005ms | native |
| array/reverse | 7.27ms | 3.69ms | 5.52ms | 5.78ms | gc-native |
| array/forEach | 0.072ms | 0.025ms | 0.020ms | 0.020ms | native |
| array/find | 0.267ms | 0.401ms | 0.253ms | 0.198ms | native |
| dom/create-elements | 0.061ms | 0.058ms | 0.058ms | — | linear-memory |
| dom/set-attributes | 0.128ms | 0.109ms | 0.108ms | — | linear-memory |
| dom/read-attributes | 0.069ms | 0.069ms | 0.069ms | — | js |
| dom/modify-text | 0.053ms | 0.055ms | 0.053ms | — | linear-memory |
| mixed/csv-parse | 0.465ms | 0.656ms | 0.534ms | 0.416ms | native |
| mixed/text-search | 0.398ms | 0.382ms | 0.465ms | 0.247ms | native |
| mixed/fibonacci | 0.134ms | 0.033ms | 0.033ms | 0.033ms | gc-native |
| mixed/matrix-multiply | 0.208ms | 0.088ms | 0.066ms | 0.060ms | native |
| mixed/sieve | 1.62ms | 0.780ms | 0.577ms | 0.385ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 5.06 | 17.71 | 5.35 | 3.11 |
| string/concat-long | 1000 | 4.31 | 5.12 | 5.13 | 2.88 |
| string/indexOf | 1000 | 18.07 | 8.55 | 12.05 | 10.23 |
| string/includes | 1000 | 18.03 | 8.65 | 12.04 | 10.35 |
| string/split | 10000 | 40.66 | 40.91 | 33.13 | 22.29 |
| string/replace | 1000 | 108.33 | 67.67 | 76.15 | 41.91 |
| string/case-convert | 2000 | 28.39 | 40.84 | 47.52 | 40.50 |
| string/substring | 10000 | 10.03 | 7.13 | 8.33 | 5.06 |
| string/trim | 10000 | 15.90 | 21.68 | 21.93 | 12.63 |
| string/startsWith-endsWith | 20000 | 21.49 | 12.08 | 9.33 | 5.26 |
| array/map-filter | 30000 | 4.90 | 2.93 | 2.00 | 1.48 |
| array/indexOf | 1000 | 4834.15 | 5520.43 | 4507.25 | 4662.30 |
| dom/create-elements | 2000 | 30.65 | 29.19 | 29.17 | — |
| dom/set-attributes | 6000 | 21.41 | 18.08 | 17.98 | — |
| dom/read-attributes | 3000 | 22.95 | 23.15 | 23.06 | — |
| dom/modify-text | 2000 | 26.41 | 27.39 | 26.30 | — |
| mixed/csv-parse | 11000 | 42.28 | 59.67 | 48.53 | 37.83 |
| mixed/text-search | 40000 | 9.96 | 9.54 | 11.62 | 6.18 |
| mixed/fibonacci | 10000 | 13.43 | 3.28 | 3.30 | 3.35 |
| mixed/matrix-multiply | 125000 | 1.66 | 0.71 | 0.53 | 0.48 |
| mixed/sieve | 200000 | 8.09 | 3.90 | 2.88 | 1.93 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 3.50x slower | 1.06x slower | 1.63x faster |
| string/concat-long | 1.19x slower | 1.19x slower | 1.50x faster |
| string/indexOf | 2.11x faster | 1.50x faster | 1.77x faster |
| string/includes | 2.08x faster | 1.50x faster | 1.74x faster |
| string/split | 1.01x slower | 1.23x faster | 1.82x faster |
| string/replace | 1.60x faster | 1.42x faster | 2.59x faster |
| string/case-convert | 1.44x slower | 1.67x slower | 1.43x slower |
| string/substring | 1.41x faster | 1.20x faster | 1.98x faster |
| string/trim | 1.36x slower | 1.38x slower | 1.26x faster |
| string/startsWith-endsWith | 1.78x faster | 2.30x faster | 4.09x faster |
| array/push-pop | 3.06x faster | 16.52x faster | 16.54x faster |
| array/sort-i32 | 1.18x faster | 1.29x faster | 1.39x faster |
| array/map-filter | 1.67x faster | 2.46x faster | 3.31x faster |
| array/reduce | 4.01x faster | 10.32x faster | 10.23x faster |
| array/indexOf | 1.14x slower | 1.07x faster | 1.04x faster |
| array/slice | 1.11x faster | 6.70x faster | 7.65x faster |
| array/reverse | 1.97x faster | 1.32x faster | 1.26x faster |
| array/forEach | 2.91x faster | 3.56x faster | 3.57x faster |
| array/find | 1.50x slower | 1.06x faster | 1.35x faster |
| dom/create-elements | 1.05x faster | 1.05x faster | — |
| dom/set-attributes | 1.18x faster | 1.19x faster | — |
| dom/read-attributes | 1.01x slower | 1.01x slower | — |
| dom/modify-text | 1.04x slower | 1.00x faster | — |
| mixed/csv-parse | 1.41x slower | 1.15x slower | 1.12x faster |
| mixed/text-search | 1.04x faster | 1.17x slower | 1.61x faster |
| mixed/fibonacci | 4.10x faster | 4.07x faster | 4.02x faster |
| mixed/matrix-multiply | 2.35x faster | 3.13x faster | 3.49x faster |
| mixed/sieve | 2.07x faster | 2.81x faster | 4.20x faster |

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
| string/concat-short | 413.2ms | 98.61ms | 131.7ms | 587.6ms | 102.0ms | 79.37ms |
| string/concat-long | 220.4ms | 51.02ms | 191.1ms | 360.3ms | 178.7ms | 90.94ms |
| string/indexOf | 136.0ms | 45.93ms | 152.0ms | 315.7ms | 153.5ms | 84.91ms |
| string/includes | 124.0ms | 37.58ms | 136.7ms | 310.9ms | 131.6ms | 93.06ms |
| string/split | 532.4ms | 6638.1ms | 455.6ms | 2099.7ms | 407.8ms | 6610.8ms |
| string/replace | 464.4ms | 1844.2ms | 462.8ms | 2003.3ms | 429.4ms | 6327.2ms |
| string/case-convert | 268.0ms | 9357.8ms | 290.6ms | 1889.5ms | 295.2ms | 3940.0ms |
| string/substring | 108.3ms | 32.59ms | 128.8ms | 248.7ms | 118.0ms | 85.47ms |
| string/trim | 214.1ms | 6584.0ms | 244.5ms | 1692.9ms | 241.0ms | 1903.1ms |
| string/startsWith-endsWith | 225.5ms | 6134.3ms | 255.5ms | 1737.6ms | 254.4ms | 3725.0ms |
| array/push-pop | 37.33ms | 26.31ms | 29.54ms | 80.93ms | 27.08ms | 21.27ms |
| array/sort-i32 | 69.83ms | 25.17ms | 52.88ms | 114.6ms | 46.47ms | 31.57ms |
| array/map-filter | 62.07ms | 28.67ms | 54.60ms | 106.6ms | 52.58ms | 35.01ms |
| array/reduce | 36.91ms | 24.21ms | 33.71ms | 87.03ms | 34.33ms | 20.19ms |
| array/indexOf | 48.66ms | 20.06ms | 36.42ms | 88.35ms | 39.11ms | 24.65ms |
| array/slice | 38.33ms | 21.86ms | 38.19ms | 200.8ms | 45.90ms | 55.96ms |
| array/reverse | 34.40ms | 21.72ms | 32.59ms | 90.08ms | 35.34ms | 26.60ms |
| array/forEach | 69.43ms | 19.59ms | 51.44ms | 91.99ms | 48.38ms | 20.74ms |
| array/find | 95.76ms | 132.2ms | 90.32ms | 347.2ms | 82.90ms | 174.7ms |
| dom/create-elements | 692.1ms | 5915.9ms | 163.8ms | 18.19ms | — | — |
| dom/set-attributes | 389.6ms | 3569.6ms | 143.2ms | 18.21ms | — | — |
| dom/read-attributes | 134.3ms | 6200.2ms | 150.5ms | 19.50ms | — | — |
| dom/modify-text | 120.5ms | 6383.8ms | 160.8ms | 19.26ms | — | — |
| mixed/csv-parse | 568.0ms | 3986.4ms | 627.1ms | 2440.8ms | 562.1ms | 6395.8ms |
| mixed/text-search | 439.3ms | 6300.3ms | 445.8ms | 1759.2ms | 482.2ms | 3690.9ms |
| mixed/fibonacci | 98.75ms | 17.55ms | 93.96ms | 74.85ms | 88.60ms | 16.25ms |
| mixed/matrix-multiply | 88.75ms | 28.68ms | 80.36ms | 262.9ms | 92.34ms | 64.33ms |
| mixed/sieve | 97.42ms | 33.76ms | 87.68ms | 257.8ms | 92.40ms | 67.58ms |
