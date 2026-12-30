# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.029ms | 0.170ms | 0.055ms | 0.029ms | js |
| string/concat-long | 0.004ms | 0.004ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.019ms | 0.009ms | 0.014ms | 0.012ms | gc-native |
| string/includes | 0.019ms | 0.009ms | 0.014ms | 0.012ms | gc-native |
| string/split | 0.424ms | 0.312ms | 0.406ms | 0.249ms | native |
| string/replace | 0.106ms | 0.059ms | 0.079ms | 0.048ms | native |
| string/case-convert | 0.056ms | 0.076ms | 0.091ms | 0.081ms | js |
| string/substring | 0.098ms | 0.056ms | 0.086ms | 0.060ms | gc-native |
| string/trim | 0.170ms | 0.199ms | 0.232ms | 0.132ms | native |
| string/startsWith-endsWith | 0.400ms | 0.240ms | 0.162ms | 0.102ms | native |
| array/push-pop | 1.51ms | 0.509ms | 0.079ms | 0.079ms | native |
| array/sort-i32 | 0.794ms | 0.696ms | 0.616ms | 0.557ms | native |
| array/map-filter | 0.128ms | 0.072ms | 0.054ms | 0.040ms | native |
| array/reduce | 2.25ms | 0.536ms | 0.174ms | 0.174ms | native |
| array/indexOf | 3.95ms | 5.09ms | 3.52ms | 3.33ms | native |
| array/slice | 0.026ms | 0.028ms | 0.011ms | 0.010ms | native |
| array/reverse | 7.83ms | 3.34ms | 5.09ms | 5.46ms | gc-native |
| array/forEach | 0.050ms | 0.021ms | 0.017ms | 0.017ms | native |
| array/find | 0.253ms | 0.364ms | 0.213ms | 0.205ms | native |
| dom/create-elements | 0.035ms | 0.037ms | 0.035ms | — | linear-memory |
| dom/set-attributes | 0.105ms | 0.098ms | 0.097ms | — | linear-memory |
| dom/read-attributes | 0.058ms | 0.062ms | 0.062ms | — | js |
| dom/modify-text | 0.029ms | 0.032ms | 0.032ms | — | js |
| mixed/csv-parse | 1.01ms | 0.515ms | 0.628ms | 0.463ms | native |
| mixed/text-search | 0.390ms | 0.366ms | 0.460ms | 0.244ms | native |
| mixed/fibonacci | 0.122ms | 0.034ms | 0.034ms | 0.037ms | linear-memory |
| mixed/matrix-multiply | 0.166ms | 0.066ms | 0.051ms | 0.044ms | native |
| mixed/sieve | 1.65ms | 0.747ms | 0.618ms | 0.333ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.88 | 17.02 | 5.48 | 2.89 |
| string/concat-long | 1000 | 3.53 | 3.97 | 5.31 | 3.27 |
| string/indexOf | 1000 | 19.17 | 9.00 | 13.62 | 11.62 |
| string/includes | 1000 | 19.23 | 9.20 | 13.66 | 11.94 |
| string/split | 10000 | 42.38 | 31.17 | 40.61 | 24.88 |
| string/replace | 1000 | 105.78 | 59.14 | 78.85 | 47.80 |
| string/case-convert | 2000 | 27.97 | 37.88 | 45.54 | 40.48 |
| string/substring | 10000 | 9.83 | 5.60 | 8.56 | 6.01 |
| string/trim | 10000 | 16.99 | 19.86 | 23.15 | 13.17 |
| string/startsWith-endsWith | 20000 | 20.02 | 12.01 | 8.11 | 5.09 |
| array/map-filter | 30000 | 4.28 | 2.41 | 1.79 | 1.33 |
| array/indexOf | 1000 | 3946.67 | 5087.74 | 3523.15 | 3329.36 |
| dom/create-elements | 2000 | 17.72 | 18.55 | 17.71 | — |
| dom/set-attributes | 6000 | 17.58 | 16.30 | 16.21 | — |
| dom/read-attributes | 3000 | 19.23 | 20.63 | 20.55 | — |
| dom/modify-text | 2000 | 14.59 | 16.25 | 16.07 | — |
| mixed/csv-parse | 11000 | 91.38 | 46.85 | 57.09 | 42.08 |
| mixed/text-search | 40000 | 9.76 | 9.14 | 11.50 | 6.10 |
| mixed/fibonacci | 10000 | 12.16 | 3.42 | 3.42 | 3.73 |
| mixed/matrix-multiply | 125000 | 1.32 | 0.53 | 0.41 | 0.35 |
| mixed/sieve | 200000 | 8.23 | 3.74 | 3.09 | 1.66 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 5.91x slower | 1.91x slower | 1.00x slower |
| string/concat-long | 1.12x slower | 1.50x slower | 1.08x faster |
| string/indexOf | 2.13x faster | 1.41x faster | 1.65x faster |
| string/includes | 2.09x faster | 1.41x faster | 1.61x faster |
| string/split | 1.36x faster | 1.04x faster | 1.70x faster |
| string/replace | 1.79x faster | 1.34x faster | 2.21x faster |
| string/case-convert | 1.35x slower | 1.63x slower | 1.45x slower |
| string/substring | 1.76x faster | 1.15x faster | 1.64x faster |
| string/trim | 1.17x slower | 1.36x slower | 1.29x faster |
| string/startsWith-endsWith | 1.67x faster | 2.47x faster | 3.94x faster |
| array/push-pop | 2.96x faster | 18.99x faster | 19.04x faster |
| array/sort-i32 | 1.14x faster | 1.29x faster | 1.43x faster |
| array/map-filter | 1.78x faster | 2.40x faster | 3.21x faster |
| array/reduce | 4.19x faster | 12.90x faster | 12.94x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.19x faster |
| array/slice | 1.06x slower | 2.46x faster | 2.69x faster |
| array/reverse | 2.35x faster | 1.54x faster | 1.43x faster |
| array/forEach | 2.39x faster | 3.02x faster | 3.03x faster |
| array/find | 1.44x slower | 1.19x faster | 1.23x faster |
| dom/create-elements | 1.05x slower | 1.00x faster | — |
| dom/set-attributes | 1.08x faster | 1.08x faster | — |
| dom/read-attributes | 1.07x slower | 1.07x slower | — |
| dom/modify-text | 1.11x slower | 1.10x slower | — |
| mixed/csv-parse | 1.95x faster | 1.60x faster | 2.17x faster |
| mixed/text-search | 1.07x faster | 1.18x slower | 1.60x faster |
| mixed/fibonacci | 3.56x faster | 3.56x faster | 3.26x faster |
| mixed/matrix-multiply | 2.49x faster | 3.24x faster | 3.77x faster |
| mixed/sieve | 2.20x faster | 2.66x faster | 4.95x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.0KB | 38.7KB |
| string/concat-long | 1.3KB | 9.6KB | 42.7KB |
| string/indexOf | 593B | 6.9KB | 38.7KB |
| string/includes | 602B | 6.9KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 158.7KB |
| string/replace | 49.5KB | 88.5KB | 130.7KB |
| string/case-convert | 50.9KB | 94.8KB | 130.7KB |
| string/substring | 438B | 6.2KB | 38.7KB |
| string/trim | 39.3KB | 77.5KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.6KB | 110.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 38.6KB |
| array/map-filter | 625B | 1.4KB | 34.6KB |
| array/reduce | 154B | 481B | 34.6KB |
| array/indexOf | 220B | 559B | 34.6KB |
| array/slice | 222B | 3.9KB | 38.7KB |
| array/reverse | 216B | 572B | 34.6KB |
| array/forEach | 154B | 480B | 34.6KB |
| array/find | 4.1KB | 1.1KB | 42.6KB |
| dom/create-elements | 6.6KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.7KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 58.1KB | 129.9KB | 194.7KB |
| mixed/text-search | 47.1KB | 96.0KB | 146.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.6KB | 42.7KB |
| mixed/sieve | 453B | 5.0KB | 42.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 480.2ms | 111.5ms | 145.5ms | 1053.1ms | 111.0ms | 96.02ms |
| string/concat-long | 235.0ms | 58.98ms | 195.5ms | 422.3ms | 179.4ms | 99.18ms |
| string/indexOf | 142.5ms | 54.37ms | 156.0ms | 366.1ms | 154.8ms | 93.12ms |
| string/includes | 123.0ms | 46.81ms | 135.5ms | 360.2ms | 160.2ms | 100.1ms |
| string/split | 583.9ms | 10703.9ms | 502.1ms | 2296.4ms | 439.3ms | 4307.6ms |
| string/replace | 443.8ms | 2370.9ms | 477.4ms | 2145.8ms | 442.1ms | 4541.7ms |
| string/case-convert | 303.9ms | 7433.1ms | 329.1ms | 2042.3ms | 314.0ms | 4814.9ms |
| string/substring | 122.2ms | 36.72ms | 142.5ms | 291.5ms | 130.4ms | 88.71ms |
| string/trim | 248.8ms | 7089.3ms | 314.0ms | 1830.4ms | 277.5ms | 4381.9ms |
| string/startsWith-endsWith | 266.0ms | 10465.1ms | 297.9ms | 1876.1ms | 270.5ms | 2401.7ms |
| array/push-pop | 39.08ms | 29.12ms | 30.46ms | 105.2ms | 31.91ms | 26.97ms |
| array/sort-i32 | 69.72ms | 30.90ms | 53.53ms | 140.8ms | 50.57ms | 35.64ms |
| array/map-filter | 57.96ms | 33.01ms | 54.05ms | 130.8ms | 49.06ms | 35.06ms |
| array/reduce | 36.49ms | 29.79ms | 33.63ms | 104.4ms | 34.24ms | 25.31ms |
| array/indexOf | 46.87ms | 24.10ms | 35.60ms | 103.4ms | 37.17ms | 28.37ms |
| array/slice | 37.82ms | 28.60ms | 39.26ms | 223.3ms | 39.13ms | 59.44ms |
| array/reverse | 40.69ms | 26.87ms | 33.40ms | 113.0ms | 34.93ms | 27.16ms |
| array/forEach | 40.70ms | 24.79ms | 34.31ms | 106.3ms | 34.47ms | 27.17ms |
| array/find | 55.35ms | 134.9ms | 55.18ms | 391.6ms | 58.35ms | 171.1ms |
| dom/create-elements | 551.0ms | 4557.7ms | 119.5ms | 20.88ms | — | — |
| dom/set-attributes | 362.9ms | 3993.6ms | 127.2ms | 24.03ms | — | — |
| dom/read-attributes | 125.2ms | 10249.4ms | 127.1ms | 23.94ms | — | — |
| dom/modify-text | 106.0ms | 6965.8ms | 122.2ms | 22.13ms | — | — |
| mixed/csv-parse | 545.1ms | 4601.5ms | 540.6ms | 2517.3ms | 560.9ms | 4916.2ms |
| mixed/text-search | 364.6ms | 4223.9ms | 406.8ms | 1916.7ms | 373.5ms | 7303.3ms |
| mixed/fibonacci | 100.6ms | 23.41ms | 89.28ms | 91.35ms | 83.45ms | 26.56ms |
| mixed/matrix-multiply | 85.00ms | 34.52ms | 76.44ms | 299.1ms | 70.28ms | 77.67ms |
| mixed/sieve | 83.41ms | 47.91ms | 77.39ms | 285.9ms | 83.33ms | 73.08ms |
