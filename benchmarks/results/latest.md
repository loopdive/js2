# js2wasm Benchmark Results

Date: 2026-12-27
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.018ms | 0.093ms | 0.020ms | 0.017ms | native |
| string/concat-long | 0.002ms | 0.002ms | 0.002ms | 0.002ms | native |
| string/indexOf | 0.010ms | 0.006ms | 0.007ms | 0.006ms | gc-native |
| string/includes | 0.010ms | 0.006ms | 0.006ms | 0.007ms | gc-native |
| string/split | 0.237ms | 0.240ms | 0.227ms | 0.203ms | native |
| string/replace | 0.048ms | 0.032ms | 0.038ms | 0.032ms | native |
| string/case-convert | 0.032ms | 0.048ms | 0.056ms | 0.053ms | js |
| string/substring | 0.050ms | 0.039ms | 0.056ms | 0.035ms | native |
| string/trim | 0.094ms | 0.130ms | 0.157ms | 0.082ms | native |
| string/startsWith-endsWith | 0.217ms | 0.146ms | 0.107ms | 0.062ms | native |
| array/push-pop | 1.12ms | 0.380ms | 0.099ms | 0.038ms | native |
| array/sort-i32 | 0.425ms | 0.473ms | 0.445ms | 0.389ms | native |
| array/map-filter | 0.085ms | 0.043ms | 0.039ms | 0.021ms | native |
| array/reduce | 1.09ms | 0.385ms | 0.098ms | 0.085ms | native |
| array/indexOf | 2.64ms | 3.43ms | 2.94ms | 2.39ms | native |
| array/slice | 0.020ms | 0.019ms | 0.006ms | 0.005ms | native |
| array/reverse | 4.76ms | 2.00ms | 2.92ms | 4.77ms | gc-native |
| array/forEach | 0.037ms | 0.011ms | 0.010ms | 0.009ms | native |
| array/find | 0.159ms | 0.193ms | 0.178ms | 0.126ms | native |
| dom/create-elements | 0.026ms | 2.08ms | 2.43ms | — | js |
| dom/set-attributes | 0.065ms | 4.96ms | 5.16ms | — | js |
| dom/read-attributes | 0.036ms | 2.78ms | 3.91ms | — | js |
| dom/modify-text | 0.017ms | 2.09ms | 2.07ms | — | js |
| mixed/csv-parse | 0.269ms | 0.401ms | 0.446ms | 0.353ms | js |
| mixed/text-search | 0.194ms | 0.301ms | 0.275ms | 0.269ms | js |
| mixed/fibonacci | 0.063ms | 0.096ms | 0.096ms | 0.077ms | js |
| mixed/matrix-multiply | 0.110ms | 0.042ms | 0.035ms | 0.025ms | native |
| mixed/sieve | 1.09ms | 0.503ms | 0.266ms | 0.132ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 1.81 | 9.32 | 2.00 | 1.65 |
| string/concat-long | 1000 | 2.35 | 1.88 | 2.30 | 1.65 |
| string/indexOf | 1000 | 10.27 | 5.71 | 6.72 | 6.42 |
| string/includes | 1000 | 10.15 | 5.82 | 6.44 | 6.96 |
| string/split | 10000 | 23.75 | 24.02 | 22.75 | 20.33 |
| string/replace | 1000 | 47.51 | 32.36 | 38.17 | 32.11 |
| string/case-convert | 2000 | 16.17 | 24.21 | 27.80 | 26.40 |
| string/substring | 10000 | 5.01 | 3.87 | 5.59 | 3.48 |
| string/trim | 10000 | 9.38 | 12.97 | 15.69 | 8.20 |
| string/startsWith-endsWith | 20000 | 10.85 | 7.32 | 5.33 | 3.12 |
| array/map-filter | 30000 | 2.84 | 1.44 | 1.29 | 0.71 |
| array/indexOf | 1000 | 2640.28 | 3433.20 | 2943.67 | 2389.45 |
| dom/create-elements | 2000 | 13.12 | 1040.62 | 1216.66 | — |
| dom/set-attributes | 6000 | 10.85 | 826.33 | 860.81 | — |
| dom/read-attributes | 3000 | 12.09 | 926.45 | 1302.15 | — |
| dom/modify-text | 2000 | 8.38 | 1047.16 | 1033.64 | — |
| mixed/csv-parse | 11000 | 24.47 | 36.46 | 40.51 | 32.09 |
| mixed/text-search | 40000 | 4.84 | 7.52 | 6.88 | 6.71 |
| mixed/fibonacci | 10000 | 6.29 | 9.58 | 9.60 | 7.67 |
| mixed/matrix-multiply | 125000 | 0.88 | 0.34 | 0.28 | 0.20 |
| mixed/sieve | 200000 | 5.46 | 2.51 | 1.33 | 0.66 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 5.15x slower | 1.10x slower | 1.10x faster |
| string/concat-long | 1.25x faster | 1.02x faster | 1.42x faster |
| string/indexOf | 1.80x faster | 1.53x faster | 1.60x faster |
| string/includes | 1.75x faster | 1.58x faster | 1.46x faster |
| string/split | 1.01x slower | 1.04x faster | 1.17x faster |
| string/replace | 1.47x faster | 1.24x faster | 1.48x faster |
| string/case-convert | 1.50x slower | 1.72x slower | 1.63x slower |
| string/substring | 1.29x faster | 1.12x slower | 1.44x faster |
| string/trim | 1.38x slower | 1.67x slower | 1.14x faster |
| string/startsWith-endsWith | 1.48x faster | 2.04x faster | 3.48x faster |
| array/push-pop | 2.96x faster | 11.30x faster | 29.58x faster |
| array/sort-i32 | 1.11x slower | 1.05x slower | 1.09x faster |
| array/map-filter | 1.97x faster | 2.21x faster | 4.01x faster |
| array/reduce | 2.84x faster | 11.16x faster | 12.86x faster |
| array/indexOf | 1.30x slower | 1.11x slower | 1.10x faster |
| array/slice | 1.04x faster | 3.41x faster | 3.97x faster |
| array/reverse | 2.38x faster | 1.63x faster | 1.00x slower |
| array/forEach | 3.25x faster | 3.75x faster | 4.21x faster |
| array/find | 1.21x slower | 1.12x slower | 1.27x faster |
| dom/create-elements | 79.30x slower | 92.72x slower | — |
| dom/set-attributes | 76.17x slower | 79.35x slower | — |
| dom/read-attributes | 76.62x slower | 107.69x slower | — |
| dom/modify-text | 125.01x slower | 123.40x slower | — |
| mixed/csv-parse | 1.49x slower | 1.66x slower | 1.31x slower |
| mixed/text-search | 1.55x slower | 1.42x slower | 1.39x slower |
| mixed/fibonacci | 1.52x slower | 1.53x slower | 1.22x slower |
| mixed/matrix-multiply | 2.63x faster | 3.11x faster | 4.39x faster |
| mixed/sieve | 2.17x faster | 4.11x faster | 8.29x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.7KB | 4.7KB | 34.6KB |
| string/concat-long | 1.4KB | 12.9KB | 50.7KB |
| string/indexOf | 573B | 12.5KB | 46.6KB |
| string/includes | 578B | 12.5KB | 46.6KB |
| string/split | 51.0KB | 74.2KB | 142.7KB |
| string/replace | 50.7KB | 73.7KB | 126.7KB |
| string/case-convert | 52.0KB | 75.0KB | 130.7KB |
| string/substring | 408B | 12.2KB | 42.7KB |
| string/trim | 40.5KB | 58.4KB | 114.7KB |
| string/startsWith-endsWith | 41.7KB | 59.8KB | 114.7KB |
| array/push-pop | 146B | 460B | 30.6KB |
| array/sort-i32 | 619B | 1.1KB | 30.6KB |
| array/map-filter | 609B | 1.1KB | 30.6KB |
| array/reduce | 139B | 453B | 30.6KB |
| array/indexOf | 205B | 510B | 30.6KB |
| array/slice | 198B | 1.9KB | 34.6KB |
| array/reverse | 196B | 603B | 30.6KB |
| array/forEach | 139B | 453B | 30.6KB |
| array/find | 4.5KB | 7.5KB | 38.6KB |
| dom/create-elements | 195.1KB | 260.6KB | — |
| dom/set-attributes | 196.3KB | 262.1KB | — |
| dom/read-attributes | 222.0KB | 317.2KB | — |
| dom/modify-text | 219.5KB | 314.2KB | — |
| mixed/csv-parse | 63.3KB | 89.7KB | 182.7KB |
| mixed/text-search | 51.4KB | 75.5KB | 142.7KB |
| mixed/fibonacci | 383B | 418B | 30.6KB |
| mixed/matrix-multiply | 933B | 2.9KB | 34.6KB |
| mixed/sieve | 418B | 2.5KB | 34.6KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 247.2ms | 94.22ms | 75.18ms | 51.05ms | 58.98ms | 58.71ms |
| string/concat-long | 132.5ms | 41.22ms | 110.3ms | 61.40ms | 130.7ms | 57.57ms |
| string/indexOf | 98.19ms | 48.59ms | 102.6ms | 59.71ms | 101.6ms | 63.86ms |
| string/includes | 74.19ms | 35.26ms | 81.89ms | 57.30ms | 86.01ms | 64.72ms |
| string/split | 328.6ms | 3431.5ms | 286.9ms | 8702.0ms | 274.3ms | 8799.4ms |
| string/replace | 231.1ms | 8297.3ms | 296.0ms | 9007.3ms | 235.2ms | 3382.8ms |
| string/case-convert | 185.0ms | 2992.5ms | 196.2ms | 3343.6ms | 194.1ms | 3483.9ms |
| string/substring | 76.84ms | 32.52ms | 86.17ms | 55.62ms | 77.08ms | 54.99ms |
| string/trim | 210.7ms | 1423.3ms | 181.0ms | 3277.0ms | 170.9ms | 3365.6ms |
| string/startsWith-endsWith | 176.6ms | 1375.6ms | 201.3ms | 13399.8ms | 178.5ms | 8798.2ms |
| array/push-pop | 39.94ms | 28.24ms | 27.55ms | 24.88ms | 27.60ms | 24.95ms |
| array/sort-i32 | 51.37ms | 27.26ms | 46.85ms | 30.93ms | 42.45ms | 33.19ms |
| array/map-filter | 48.09ms | 29.03ms | 49.57ms | 33.59ms | 47.59ms | 33.57ms |
| array/reduce | 33.32ms | 26.15ms | 33.55ms | 24.79ms | 31.91ms | 23.78ms |
| array/indexOf | 43.71ms | 22.75ms | 36.50ms | 27.52ms | 36.92ms | 24.97ms |
| array/slice | 34.88ms | 23.98ms | 35.52ms | 41.30ms | 40.14ms | 42.65ms |
| array/reverse | 34.47ms | 24.18ms | 33.69ms | 27.12ms | 33.01ms | 25.99ms |
| array/forEach | 37.27ms | 22.36ms | 32.98ms | 25.62ms | 32.46ms | 22.64ms |
| array/find | 45.47ms | 97.91ms | 55.60ms | 129.3ms | 52.95ms | 122.1ms |
| dom/create-elements | 2484.4ms | 1717.9ms | 1716.8ms | 8723.0ms | — | — |
| dom/set-attributes | 1699.3ms | 3978.3ms | 1493.0ms | 4226.4ms | — | — |
| dom/read-attributes | 1754.2ms | 1824.3ms | 1828.9ms | 9342.9ms | — | — |
| dom/modify-text | 1713.7ms | 4298.8ms | 1860.9ms | 9822.9ms | — | — |
| mixed/csv-parse | 320.5ms | 1396.2ms | 333.2ms | 8723.9ms | 281.8ms | 4171.8ms |
| mixed/text-search | 223.4ms | 1353.9ms | 240.9ms | 3438.7ms | 215.4ms | 3640.6ms |
| mixed/fibonacci | 66.85ms | 25.83ms | 53.22ms | 25.22ms | 56.09ms | 24.95ms |
| mixed/matrix-multiply | 58.97ms | 28.71ms | 52.59ms | 45.33ms | 50.13ms | 46.36ms |
| mixed/sieve | 55.09ms | 34.93ms | 51.14ms | 44.73ms | 54.80ms | 43.48ms |
