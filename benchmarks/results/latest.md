# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.023ms | 0.106ms | 0.035ms | 0.018ms | native |
| string/concat-long | 0.003ms | 0.002ms | 0.003ms | 0.002ms | native |
| string/indexOf | 0.011ms | 0.006ms | 0.008ms | 0.007ms | gc-native |
| string/includes | 0.011ms | 0.006ms | 0.008ms | 0.007ms | gc-native |
| string/split | 0.227ms | 0.181ms | 0.211ms | 0.149ms | native |
| string/replace | 0.051ms | 0.035ms | 0.044ms | 0.028ms | native |
| string/case-convert | 0.035ms | 0.053ms | 0.058ms | 0.050ms | js |
| string/substring | 0.053ms | 0.039ms | 0.048ms | 0.036ms | native |
| string/trim | 0.099ms | 0.137ms | 0.137ms | 0.078ms | native |
| string/startsWith-endsWith | 0.228ms | 0.148ms | 0.104ms | 0.062ms | native |
| array/push-pop | 1.14ms | 0.391ms | 0.042ms | 0.040ms | native |
| array/sort-i32 | 0.440ms | 0.502ms | 0.452ms | 0.385ms | native |
| array/map-filter | 0.085ms | 0.045ms | 0.033ms | 0.021ms | native |
| array/reduce | 1.16ms | 0.403ms | 0.089ms | 0.089ms | native |
| array/indexOf | 2.68ms | 3.45ms | 2.40ms | 2.42ms | linear-memory |
| array/slice | 0.022ms | 0.022ms | 0.005ms | 0.005ms | native |
| array/reverse | 4.81ms | 1.95ms | 2.64ms | 2.85ms | gc-native |
| array/forEach | 0.038ms | 0.011ms | 0.009ms | 0.009ms | native |
| array/find | 0.166ms | 0.199ms | 0.134ms | 0.125ms | native |
| dom/create-elements | 0.026ms | 0.037ms | 0.028ms | — | js |
| dom/set-attributes | 0.068ms | 0.058ms | 0.056ms | — | linear-memory |
| dom/read-attributes | 0.044ms | 0.036ms | 0.036ms | — | linear-memory |
| dom/modify-text | 0.019ms | 0.022ms | 0.020ms | — | js |
| mixed/csv-parse | 0.299ms | 0.330ms | 0.351ms | 0.257ms | native |
| mixed/text-search | 0.211ms | 0.224ms | 0.303ms | 0.162ms | native |
| mixed/fibonacci | 0.065ms | 0.026ms | 0.026ms | 0.026ms | native |
| mixed/matrix-multiply | 0.110ms | 0.041ms | 0.029ms | 0.026ms | native |
| mixed/sieve | 1.19ms | 0.525ms | 0.305ms | 0.137ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.32 | 10.57 | 3.53 | 1.79 |
| string/concat-long | 1000 | 2.71 | 2.46 | 2.70 | 1.68 |
| string/indexOf | 1000 | 10.97 | 5.57 | 7.54 | 6.91 |
| string/includes | 1000 | 10.87 | 5.76 | 7.56 | 7.29 |
| string/split | 10000 | 22.73 | 18.06 | 21.11 | 14.89 |
| string/replace | 1000 | 50.53 | 35.21 | 43.60 | 28.30 |
| string/case-convert | 2000 | 17.56 | 26.43 | 29.04 | 24.90 |
| string/substring | 10000 | 5.30 | 3.91 | 4.81 | 3.62 |
| string/trim | 10000 | 9.90 | 13.69 | 13.73 | 7.82 |
| string/startsWith-endsWith | 20000 | 11.41 | 7.38 | 5.21 | 3.12 |
| array/map-filter | 30000 | 2.85 | 1.50 | 1.11 | 0.70 |
| array/indexOf | 1000 | 2680.90 | 3452.41 | 2403.12 | 2424.19 |
| dom/create-elements | 2000 | 13.02 | 18.47 | 13.78 | — |
| dom/set-attributes | 6000 | 11.29 | 9.74 | 9.40 | — |
| dom/read-attributes | 3000 | 14.51 | 12.05 | 11.88 | — |
| dom/modify-text | 2000 | 9.63 | 10.90 | 10.10 | — |
| mixed/csv-parse | 11000 | 27.21 | 29.99 | 31.90 | 23.39 |
| mixed/text-search | 40000 | 5.29 | 5.61 | 7.59 | 4.05 |
| mixed/fibonacci | 10000 | 6.52 | 2.61 | 2.60 | 2.60 |
| mixed/matrix-multiply | 125000 | 0.88 | 0.33 | 0.23 | 0.21 |
| mixed/sieve | 200000 | 5.94 | 2.63 | 1.53 | 0.68 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.56x slower | 1.52x slower | 1.30x faster |
| string/concat-long | 1.10x faster | 1.01x faster | 1.62x faster |
| string/indexOf | 1.97x faster | 1.45x faster | 1.59x faster |
| string/includes | 1.89x faster | 1.44x faster | 1.49x faster |
| string/split | 1.26x faster | 1.08x faster | 1.53x faster |
| string/replace | 1.44x faster | 1.16x faster | 1.79x faster |
| string/case-convert | 1.51x slower | 1.65x slower | 1.42x slower |
| string/substring | 1.36x faster | 1.10x faster | 1.47x faster |
| string/trim | 1.38x slower | 1.39x slower | 1.27x faster |
| string/startsWith-endsWith | 1.54x faster | 2.19x faster | 3.65x faster |
| array/push-pop | 2.91x faster | 27.33x faster | 28.25x faster |
| array/sort-i32 | 1.14x slower | 1.03x slower | 1.14x faster |
| array/map-filter | 1.89x faster | 2.56x faster | 4.06x faster |
| array/reduce | 2.87x faster | 12.92x faster | 12.93x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.11x faster |
| array/slice | 1.00x faster | 4.04x faster | 4.42x faster |
| array/reverse | 2.47x faster | 1.82x faster | 1.68x faster |
| array/forEach | 3.58x faster | 4.36x faster | 4.40x faster |
| array/find | 1.20x slower | 1.24x faster | 1.33x faster |
| dom/create-elements | 1.42x slower | 1.06x slower | — |
| dom/set-attributes | 1.16x faster | 1.20x faster | — |
| dom/read-attributes | 1.20x faster | 1.22x faster | — |
| dom/modify-text | 1.13x slower | 1.05x slower | — |
| mixed/csv-parse | 1.10x slower | 1.17x slower | 1.16x faster |
| mixed/text-search | 1.06x slower | 1.43x slower | 1.31x faster |
| mixed/fibonacci | 2.50x faster | 2.51x faster | 2.51x faster |
| mixed/matrix-multiply | 2.66x faster | 3.78x faster | 4.26x faster |
| mixed/sieve | 2.26x faster | 3.89x faster | 8.69x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.9KB | 38.7KB |
| string/concat-long | 1.3KB | 9.5KB | 42.7KB |
| string/indexOf | 593B | 6.8KB | 38.7KB |
| string/includes | 602B | 6.8KB | 38.7KB |
| string/split | 50.0KB | 104.3KB | 150.7KB |
| string/replace | 49.5KB | 88.4KB | 126.7KB |
| string/case-convert | 50.8KB | 94.4KB | 122.7KB |
| string/substring | 438B | 6.1KB | 38.7KB |
| string/trim | 39.3KB | 77.1KB | 106.7KB |
| string/startsWith-endsWith | 40.7KB | 78.3KB | 106.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 34.6KB |
| array/map-filter | 625B | 1.4KB | 30.6KB |
| array/reduce | 154B | 481B | 30.6KB |
| array/indexOf | 220B | 559B | 30.6KB |
| array/slice | 222B | 3.8KB | 34.7KB |
| array/reverse | 216B | 572B | 30.6KB |
| array/forEach | 154B | 480B | 30.6KB |
| array/find | 4.1KB | 1.1KB | 38.6KB |
| dom/create-elements | 6.6KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.7KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 58.1KB | 129.7KB | 178.7KB |
| mixed/text-search | 47.1KB | 95.9KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 301.1ms | 106.0ms | 94.73ms | 687.1ms | 90.36ms | 63.42ms |
| string/concat-long | 167.4ms | 44.91ms | 137.3ms | 285.0ms | 126.6ms | 68.32ms |
| string/indexOf | 107.3ms | 37.84ms | 111.6ms | 259.7ms | 111.1ms | 77.05ms |
| string/includes | 98.16ms | 36.22ms | 99.51ms | 256.6ms | 99.21ms | 70.13ms |
| string/split | 382.6ms | 3389.1ms | 334.8ms | 1597.9ms | 382.0ms | 3454.1ms |
| string/replace | 283.5ms | 3597.5ms | 317.8ms | 1424.4ms | 302.9ms | 8246.9ms |
| string/case-convert | 246.5ms | 3153.9ms | 234.7ms | 1407.2ms | 222.0ms | 1550.3ms |
| string/substring | 101.5ms | 31.14ms | 105.7ms | 230.4ms | 97.69ms | 65.86ms |
| string/trim | 190.5ms | 8749.3ms | 260.7ms | 1352.5ms | 212.2ms | 13843.6ms |
| string/startsWith-endsWith | 221.1ms | 8868.0ms | 215.0ms | 1309.5ms | 208.0ms | 3524.0ms |
| array/push-pop | 42.26ms | 28.41ms | 30.67ms | 99.36ms | 29.59ms | 23.99ms |
| array/sort-i32 | 58.47ms | 28.46ms | 52.44ms | 127.4ms | 46.12ms | 32.94ms |
| array/map-filter | 53.65ms | 28.74ms | 50.32ms | 116.7ms | 45.40ms | 31.10ms |
| array/reduce | 43.47ms | 28.12ms | 36.70ms | 113.9ms | 36.49ms | 23.90ms |
| array/indexOf | 48.31ms | 23.24ms | 38.11ms | 100.2ms | 38.16ms | 23.45ms |
| array/slice | 36.55ms | 24.90ms | 38.44ms | 176.2ms | 39.65ms | 51.44ms |
| array/reverse | 36.84ms | 23.94ms | 37.78ms | 100.7ms | 37.56ms | 27.42ms |
| array/forEach | 36.85ms | 21.69ms | 64.04ms | 105.3ms | 34.45ms | 23.64ms |
| array/find | 51.94ms | 97.38ms | 47.71ms | 284.9ms | 49.53ms | 124.9ms |
| dom/create-elements | 280.1ms | 2733.7ms | 150.7ms | 22.08ms | — | — |
| dom/set-attributes | 262.7ms | 8272.8ms | 96.99ms | 21.70ms | — | — |
| dom/read-attributes | 111.0ms | 3528.7ms | 100.8ms | 21.55ms | — | — |
| dom/modify-text | 87.44ms | 3148.3ms | 87.50ms | 20.49ms | — | — |
| mixed/csv-parse | 356.6ms | 9182.5ms | 401.4ms | 1753.8ms | 355.5ms | 3835.9ms |
| mixed/text-search | 252.2ms | 8867.3ms | 290.3ms | 1432.9ms | 275.7ms | 9458.5ms |
| mixed/fibonacci | 75.89ms | 22.13ms | 63.87ms | 97.96ms | 63.42ms | 19.69ms |
| mixed/matrix-multiply | 69.19ms | 33.52ms | 71.20ms | 217.5ms | 56.33ms | 67.13ms |
| mixed/sieve | 58.98ms | 37.56ms | 58.42ms | 218.6ms | 62.50ms | 56.81ms |
