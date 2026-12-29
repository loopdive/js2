# js2wasm Benchmark Results

Date: 2026-12-29
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.024ms | 0.136ms | 0.045ms | 0.029ms | js |
| string/concat-long | 0.004ms | 0.004ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.017ms | 0.008ms | 0.012ms | 0.011ms | gc-native |
| string/includes | 0.016ms | 0.008ms | 0.012ms | 0.010ms | gc-native |
| string/split | 0.350ms | 0.310ms | 0.406ms | 0.272ms | native |
| string/replace | 0.088ms | 0.053ms | 0.075ms | 0.046ms | native |
| string/case-convert | 0.054ms | 0.075ms | 0.089ms | 0.081ms | js |
| string/substring | 0.098ms | 0.056ms | 0.086ms | 0.062ms | gc-native |
| string/trim | 0.160ms | 0.195ms | 0.231ms | 0.124ms | native |
| string/startsWith-endsWith | 0.357ms | 0.220ms | 0.152ms | 0.095ms | native |
| array/push-pop | 1.50ms | 0.512ms | 0.069ms | 0.069ms | linear-memory |
| array/sort-i32 | 0.663ms | 0.626ms | 0.547ms | 0.504ms | native |
| array/map-filter | 0.118ms | 0.061ms | 0.048ms | 0.036ms | native |
| array/reduce | 2.17ms | 0.565ms | 0.163ms | 0.163ms | linear-memory |
| array/indexOf | 3.88ms | 4.87ms | 3.62ms | 3.15ms | native |
| array/slice | 0.034ms | 0.016ms | 0.009ms | 0.008ms | native |
| array/reverse | 7.54ms | 3.25ms | 4.20ms | 4.86ms | gc-native |
| array/forEach | 0.049ms | 0.018ms | 0.016ms | 0.016ms | native |
| array/find | 0.234ms | 0.323ms | 0.196ms | 0.196ms | native |
| dom/create-elements | 0.035ms | 0.033ms | 0.034ms | — | gc-native |
| dom/set-attributes | 0.096ms | 0.089ms | 0.095ms | — | gc-native |
| dom/read-attributes | 0.054ms | 0.056ms | 0.055ms | — | js |
| dom/modify-text | 0.027ms | 0.028ms | 0.028ms | — | js |
| mixed/csv-parse | 0.407ms | 0.828ms | 0.564ms | 0.451ms | js |
| mixed/text-search | 0.335ms | 0.318ms | 0.411ms | 0.268ms | native |
| mixed/fibonacci | 0.110ms | 0.034ms | 0.034ms | 0.034ms | native |
| mixed/matrix-multiply | 0.170ms | 0.060ms | 0.047ms | 0.043ms | native |
| mixed/sieve | 1.65ms | 0.720ms | 0.561ms | 0.256ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.44 | 13.60 | 4.47 | 2.86 |
| string/concat-long | 1000 | 3.70 | 3.74 | 5.29 | 3.05 |
| string/indexOf | 1000 | 17.13 | 7.79 | 12.39 | 10.58 |
| string/includes | 1000 | 16.35 | 7.67 | 11.88 | 10.05 |
| string/split | 10000 | 34.98 | 31.04 | 40.61 | 27.19 |
| string/replace | 1000 | 88.10 | 53.26 | 74.89 | 45.64 |
| string/case-convert | 2000 | 27.23 | 37.59 | 44.65 | 40.52 |
| string/substring | 10000 | 9.77 | 5.63 | 8.57 | 6.19 |
| string/trim | 10000 | 15.95 | 19.48 | 23.08 | 12.38 |
| string/startsWith-endsWith | 20000 | 17.83 | 10.99 | 7.60 | 4.73 |
| array/map-filter | 30000 | 3.95 | 2.04 | 1.61 | 1.19 |
| array/indexOf | 1000 | 3876.84 | 4870.55 | 3619.58 | 3154.36 |
| dom/create-elements | 2000 | 17.26 | 16.56 | 16.90 | — |
| dom/set-attributes | 6000 | 16.02 | 14.85 | 15.79 | — |
| dom/read-attributes | 3000 | 18.04 | 18.61 | 18.31 | — |
| dom/modify-text | 2000 | 13.37 | 13.82 | 13.96 | — |
| mixed/csv-parse | 11000 | 37.00 | 75.28 | 51.24 | 41.05 |
| mixed/text-search | 40000 | 8.37 | 7.95 | 10.29 | 6.71 |
| mixed/fibonacci | 10000 | 11.03 | 3.39 | 3.40 | 3.38 |
| mixed/matrix-multiply | 125000 | 1.36 | 0.48 | 0.37 | 0.34 |
| mixed/sieve | 200000 | 8.25 | 3.60 | 2.80 | 1.28 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 5.58x slower | 1.83x slower | 1.17x slower |
| string/concat-long | 1.01x slower | 1.43x slower | 1.21x faster |
| string/indexOf | 2.20x faster | 1.38x faster | 1.62x faster |
| string/includes | 2.13x faster | 1.38x faster | 1.63x faster |
| string/split | 1.13x faster | 1.16x slower | 1.29x faster |
| string/replace | 1.65x faster | 1.18x faster | 1.93x faster |
| string/case-convert | 1.38x slower | 1.64x slower | 1.49x slower |
| string/substring | 1.73x faster | 1.14x faster | 1.58x faster |
| string/trim | 1.22x slower | 1.45x slower | 1.29x faster |
| string/startsWith-endsWith | 1.62x faster | 2.34x faster | 3.76x faster |
| array/push-pop | 2.92x faster | 21.57x faster | 21.53x faster |
| array/sort-i32 | 1.06x faster | 1.21x faster | 1.32x faster |
| array/map-filter | 1.93x faster | 2.45x faster | 3.33x faster |
| array/reduce | 3.83x faster | 13.33x faster | 13.26x faster |
| array/indexOf | 1.26x slower | 1.07x faster | 1.23x faster |
| array/slice | 2.19x faster | 3.62x faster | 4.10x faster |
| array/reverse | 2.32x faster | 1.80x faster | 1.55x faster |
| array/forEach | 2.68x faster | 3.12x faster | 3.14x faster |
| array/find | 1.38x slower | 1.20x faster | 1.20x faster |
| dom/create-elements | 1.04x faster | 1.02x faster | — |
| dom/set-attributes | 1.08x faster | 1.01x faster | — |
| dom/read-attributes | 1.03x slower | 1.01x slower | — |
| dom/modify-text | 1.03x slower | 1.04x slower | — |
| mixed/csv-parse | 2.03x slower | 1.38x slower | 1.11x slower |
| mixed/text-search | 1.05x faster | 1.23x slower | 1.25x faster |
| mixed/fibonacci | 3.26x faster | 3.24x faster | 3.27x faster |
| mixed/matrix-multiply | 2.86x faster | 3.66x faster | 3.96x faster |
| mixed/sieve | 2.29x faster | 2.94x faster | 6.45x faster |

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
| array/sort-i32 | 629B | 1.4KB | 38.6KB |
| array/map-filter | 625B | 1.4KB | 34.6KB |
| array/reduce | 154B | 481B | 34.6KB |
| array/indexOf | 220B | 559B | 34.6KB |
| array/slice | 222B | 3.8KB | 34.7KB |
| array/reverse | 216B | 572B | 34.6KB |
| array/forEach | 154B | 480B | 34.6KB |
| array/find | 4.1KB | 1.1KB | 42.6KB |
| dom/create-elements | 6.6KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.7KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 58.2KB | 129.5KB | 174.7KB |
| mixed/text-search | 47.1KB | 95.9KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 42.7KB |
| mixed/sieve | 453B | 4.9KB | 42.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 376.9ms | 103.2ms | 126.3ms | 3902.8ms | 88.62ms | 64.91ms |
| string/concat-long | 203.7ms | 53.10ms | 161.2ms | 344.9ms | 160.7ms | 77.16ms |
| string/indexOf | 128.2ms | 46.90ms | 122.7ms | 296.9ms | 140.7ms | 84.49ms |
| string/includes | 108.4ms | 37.64ms | 110.0ms | 300.8ms | 108.5ms | 75.85ms |
| string/split | 441.8ms | 9259.2ms | 408.3ms | 1979.8ms | 429.6ms | 9578.6ms |
| string/replace | 357.6ms | 9035.0ms | 436.9ms | 1866.4ms | 408.4ms | 3414.3ms |
| string/case-convert | 235.6ms | 3640.9ms | 319.1ms | 1748.5ms | 287.9ms | 9250.9ms |
| string/substring | 112.5ms | 32.81ms | 124.1ms | 251.2ms | 119.0ms | 78.40ms |
| string/trim | 205.5ms | 3740.5ms | 281.4ms | 1596.3ms | 245.5ms | 9497.0ms |
| string/startsWith-endsWith | 234.1ms | 9345.4ms | 250.0ms | 1508.6ms | 230.8ms | 3282.2ms |
| array/push-pop | 40.33ms | 27.87ms | 29.09ms | 92.65ms | 27.01ms | 22.79ms |
| array/sort-i32 | 57.00ms | 26.79ms | 52.08ms | 117.5ms | 43.48ms | 27.46ms |
| array/map-filter | 56.79ms | 27.26ms | 48.19ms | 120.0ms | 55.00ms | 31.66ms |
| array/reduce | 34.98ms | 28.53ms | 32.73ms | 98.51ms | 33.48ms | 22.38ms |
| array/indexOf | 58.56ms | 22.98ms | 36.58ms | 100.3ms | 39.16ms | 24.33ms |
| array/slice | 36.74ms | 24.82ms | 38.86ms | 200.0ms | 40.20ms | 51.90ms |
| array/reverse | 39.84ms | 23.40ms | 36.33ms | 102.1ms | 37.00ms | 24.65ms |
| array/forEach | 37.20ms | 24.14ms | 33.42ms | 98.88ms | 34.51ms | 24.08ms |
| array/find | 52.69ms | 110.9ms | 53.82ms | 319.3ms | 51.42ms | 145.4ms |
| dom/create-elements | 309.4ms | 13889.6ms | 122.8ms | 21.21ms | — | — |
| dom/set-attributes | 306.4ms | 14480.5ms | 134.4ms | 19.71ms | — | — |
| dom/read-attributes | 116.1ms | 9130.4ms | 126.0ms | 20.61ms | — | — |
| dom/modify-text | 104.7ms | 3602.9ms | 107.0ms | 19.53ms | — | — |
| mixed/csv-parse | 412.3ms | 1758.5ms | 486.2ms | 2019.3ms | 404.0ms | 3594.6ms |
| mixed/text-search | 315.5ms | 14482.9ms | 344.6ms | 1490.4ms | 324.0ms | 14818.7ms |
| mixed/fibonacci | 89.29ms | 20.09ms | 71.84ms | 89.23ms | 77.03ms | 18.62ms |
| mixed/matrix-multiply | 78.99ms | 32.82ms | 73.02ms | 249.9ms | 66.26ms | 63.71ms |
| mixed/sieve | 72.28ms | 40.54ms | 69.43ms | 249.6ms | 74.18ms | 63.20ms |
