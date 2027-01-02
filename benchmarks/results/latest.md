# js2wasm Benchmark Results

Date: 2027-01-02
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.029ms | 0.135ms | 0.044ms | 0.025ms | native |
| string/concat-long | 0.003ms | 0.003ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.015ms | 0.007ms | 0.010ms | 0.007ms | native |
| string/includes | 0.015ms | 0.007ms | 0.009ms | 0.008ms | gc-native |
| string/split | 0.327ms | 0.286ms | 0.337ms | 0.194ms | native |
| string/replace | 0.076ms | 0.043ms | 0.064ms | 0.038ms | native |
| string/case-convert | 0.045ms | 0.060ms | 0.073ms | 0.071ms | js |
| string/substring | 0.081ms | 0.058ms | 0.071ms | 0.050ms | native |
| string/trim | 0.135ms | 0.129ms | 0.135ms | 0.099ms | native |
| string/startsWith-endsWith | 0.320ms | 0.162ms | 0.096ms | 0.060ms | native |
| array/push-pop | 1.38ms | 0.479ms | 0.063ms | 0.089ms | linear-memory |
| array/sort-i32 | 0.657ms | 0.596ms | 0.526ms | 0.460ms | native |
| array/map-filter | 0.109ms | 0.056ms | 0.043ms | 0.031ms | native |
| array/reduce | 1.96ms | 0.500ms | 0.145ms | 0.145ms | native |
| array/indexOf | 3.47ms | 4.39ms | 3.12ms | 2.76ms | native |
| array/slice | 0.033ms | 0.015ms | 0.008ms | 0.007ms | native |
| array/reverse | 6.87ms | 2.91ms | 3.82ms | 4.38ms | gc-native |
| array/forEach | 0.045ms | 0.017ms | 0.015ms | 0.014ms | native |
| array/find | 0.214ms | 0.300ms | 0.181ms | 0.183ms | linear-memory |
| dom/create-elements | 0.032ms | 0.033ms | 0.034ms | — | js |
| dom/set-attributes | 0.089ms | 0.080ms | 0.081ms | — | gc-native |
| dom/read-attributes | 0.048ms | 0.049ms | 0.051ms | — | js |
| dom/modify-text | 0.024ms | 0.025ms | 0.025ms | — | js |
| mixed/csv-parse | 0.366ms | 0.372ms | 0.376ms | 0.270ms | native |
| mixed/text-search | 0.318ms | 0.253ms | 0.568ms | 0.158ms | native |
| mixed/fibonacci | 0.097ms | 0.030ms | 0.030ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.149ms | 0.055ms | 0.040ms | 0.037ms | native |
| mixed/sieve | 1.48ms | 0.645ms | 0.446ms | 0.205ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.90 | 13.47 | 4.39 | 2.47 |
| string/concat-long | 1000 | 3.26 | 3.15 | 4.87 | 2.56 |
| string/indexOf | 1000 | 14.85 | 7.38 | 9.66 | 7.11 |
| string/includes | 1000 | 14.65 | 7.47 | 9.24 | 7.84 |
| string/split | 10000 | 32.74 | 28.63 | 33.75 | 19.39 |
| string/replace | 1000 | 75.99 | 43.21 | 64.10 | 38.25 |
| string/case-convert | 2000 | 22.54 | 30.01 | 36.30 | 35.48 |
| string/substring | 10000 | 8.14 | 5.77 | 7.15 | 4.95 |
| string/trim | 10000 | 13.47 | 12.94 | 13.50 | 9.88 |
| string/startsWith-endsWith | 20000 | 16.01 | 8.12 | 4.80 | 3.01 |
| array/map-filter | 30000 | 3.63 | 1.88 | 1.44 | 1.03 |
| array/indexOf | 1000 | 3467.80 | 4392.96 | 3117.07 | 2762.67 |
| dom/create-elements | 2000 | 15.85 | 16.55 | 17.13 | — |
| dom/set-attributes | 6000 | 14.76 | 13.27 | 13.57 | — |
| dom/read-attributes | 3000 | 15.87 | 16.21 | 16.89 | — |
| dom/modify-text | 2000 | 11.83 | 12.71 | 12.68 | — |
| mixed/csv-parse | 11000 | 33.29 | 33.83 | 34.20 | 24.54 |
| mixed/text-search | 40000 | 7.96 | 6.32 | 14.21 | 3.94 |
| mixed/fibonacci | 10000 | 9.74 | 3.00 | 3.00 | 3.00 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.44 | 0.32 | 0.30 |
| mixed/sieve | 200000 | 7.41 | 3.23 | 2.23 | 1.02 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.64x slower | 1.51x slower | 1.18x faster |
| string/concat-long | 1.04x faster | 1.49x slower | 1.27x faster |
| string/indexOf | 2.01x faster | 1.54x faster | 2.09x faster |
| string/includes | 1.96x faster | 1.59x faster | 1.87x faster |
| string/split | 1.14x faster | 1.03x slower | 1.69x faster |
| string/replace | 1.76x faster | 1.19x faster | 1.99x faster |
| string/case-convert | 1.33x slower | 1.61x slower | 1.57x slower |
| string/substring | 1.41x faster | 1.14x faster | 1.64x faster |
| string/trim | 1.04x faster | 1.00x slower | 1.36x faster |
| string/startsWith-endsWith | 1.97x faster | 3.33x faster | 5.32x faster |
| array/push-pop | 2.87x faster | 21.81x faster | 15.39x faster |
| array/sort-i32 | 1.10x faster | 1.25x faster | 1.43x faster |
| array/map-filter | 1.93x faster | 2.52x faster | 3.51x faster |
| array/reduce | 3.92x faster | 13.47x faster | 13.48x faster |
| array/indexOf | 1.27x slower | 1.11x faster | 1.26x faster |
| array/slice | 2.24x faster | 4.04x faster | 4.41x faster |
| array/reverse | 2.36x faster | 1.80x faster | 1.57x faster |
| array/forEach | 2.68x faster | 3.09x faster | 3.12x faster |
| array/find | 1.40x slower | 1.18x faster | 1.17x faster |
| dom/create-elements | 1.04x slower | 1.08x slower | — |
| dom/set-attributes | 1.11x faster | 1.09x faster | — |
| dom/read-attributes | 1.02x slower | 1.06x slower | — |
| dom/modify-text | 1.07x slower | 1.07x slower | — |
| mixed/csv-parse | 1.02x slower | 1.03x slower | 1.36x faster |
| mixed/text-search | 1.26x faster | 1.78x slower | 2.02x faster |
| mixed/fibonacci | 3.25x faster | 3.25x faster | 3.25x faster |
| mixed/matrix-multiply | 2.73x faster | 3.74x faster | 4.00x faster |
| mixed/sieve | 2.30x faster | 3.32x faster | 7.23x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.4KB | 46.8KB |
| string/concat-long | 1.3KB | 10.9KB | 46.8KB |
| string/indexOf | 593B | 6.5KB | 46.7KB |
| string/includes | 602B | 6.5KB | 46.7KB |
| string/split | 18.6KB | 54.8KB | 102.8KB |
| string/replace | 14.0KB | 34.9KB | 82.8KB |
| string/case-convert | 22.4KB | 48.7KB | 94.8KB |
| string/substring | 616B | 7.2KB | 46.8KB |
| string/trim | 9.1KB | 28.8KB | 78.8KB |
| string/startsWith-endsWith | 12.1KB | 32.6KB | 82.8KB |
| array/push-pop | 161B | 537B | 38.7KB |
| array/sort-i32 | 4.5KB | 9.7KB | 50.7KB |
| array/map-filter | 625B | 1.6KB | 38.7KB |
| array/reduce | 154B | 604B | 38.7KB |
| array/indexOf | 220B | 686B | 38.7KB |
| array/slice | 222B | 4.8KB | 42.8KB |
| array/reverse | 4.1KB | 8.8KB | 42.7KB |
| array/forEach | 154B | 603B | 38.7KB |
| array/find | 4.1KB | 1.2KB | 46.7KB |
| dom/create-elements | 6.5KB | 207B | — |
| dom/set-attributes | 6.7KB | 455B | — |
| dom/read-attributes | 6.6KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 54.6KB | 123.3KB | 202.8KB |
| mixed/text-search | 42.7KB | 87.1KB | 146.8KB |
| mixed/fibonacci | 92B | 90B | 38.7KB |
| mixed/matrix-multiply | 941B | 6.4KB | 50.8KB |
| mixed/sieve | 447B | 5.7KB | 46.8KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 358.8ms | 107.2ms | 120.8ms | 3944.7ms | 90.60ms | 74.77ms |
| string/concat-long | 193.3ms | 53.30ms | 170.2ms | 376.4ms | 147.6ms | 80.06ms |
| string/indexOf | 114.0ms | 39.89ms | 129.2ms | 284.0ms | 133.4ms | 88.77ms |
| string/includes | 100.6ms | 41.43ms | 115.0ms | 332.8ms | 116.8ms | 69.58ms |
| string/split | 256.1ms | 232.6ms | 280.2ms | 1168.8ms | 258.4ms | 3648.9ms |
| string/replace | 169.9ms | 181.1ms | 212.2ms | 764.1ms | 198.7ms | 3662.4ms |
| string/case-convert | 214.4ms | 154.9ms | 229.5ms | 939.3ms | 210.6ms | 3484.6ms |
| string/substring | 124.7ms | 41.25ms | 126.1ms | 264.6ms | 106.6ms | 66.97ms |
| string/trim | 145.3ms | 122.6ms | 169.2ms | 653.7ms | 185.9ms | 8812.6ms |
| string/startsWith-endsWith | 167.7ms | 147.3ms | 188.9ms | 725.4ms | 175.0ms | 4109.8ms |
| array/push-pop | 44.94ms | 30.55ms | 47.70ms | 103.0ms | 39.90ms | 30.08ms |
| array/sort-i32 | 97.00ms | 117.0ms | 86.48ms | 436.3ms | 80.40ms | 140.5ms |
| array/map-filter | 67.23ms | 33.33ms | 53.34ms | 133.0ms | 50.17ms | 33.14ms |
| array/reduce | 37.71ms | 33.55ms | 42.68ms | 104.8ms | 37.91ms | 24.50ms |
| array/indexOf | 41.12ms | 23.52ms | 41.15ms | 101.9ms | 38.93ms | 26.09ms |
| array/slice | 40.33ms | 27.74ms | 42.45ms | 216.6ms | 41.94ms | 57.33ms |
| array/reverse | 62.56ms | 103.3ms | 67.34ms | 422.0ms | 60.96ms | 140.8ms |
| array/forEach | 38.18ms | 24.24ms | 33.37ms | 104.1ms | 36.68ms | 23.50ms |
| array/find | 57.20ms | 105.7ms | 68.82ms | 286.5ms | 73.98ms | 137.3ms |
| dom/create-elements | 468.3ms | 3207.5ms | 115.6ms | 23.12ms | — | — |
| dom/set-attributes | 385.5ms | 9034.7ms | 133.1ms | 20.47ms | — | — |
| dom/read-attributes | 122.7ms | 9140.1ms | 123.8ms | 20.58ms | — | — |
| dom/modify-text | 98.80ms | 9282.0ms | 105.3ms | 20.90ms | — | — |
| mixed/csv-parse | 531.7ms | 271.2ms | 572.5ms | 1853.5ms | 502.1ms | 14645.7ms |
| mixed/text-search | 321.3ms | 239.9ms | 387.6ms | 1378.6ms | 420.9ms | 8881.8ms |
| mixed/fibonacci | 81.82ms | 20.36ms | 68.36ms | 97.88ms | 66.16ms | 18.55ms |
| mixed/matrix-multiply | 89.63ms | 31.35ms | 72.58ms | 268.8ms | 82.47ms | 63.44ms |
| mixed/sieve | 92.07ms | 45.55ms | 86.30ms | 273.3ms | 80.13ms | 65.43ms |
