# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.035ms | 0.169ms | 0.056ms | 0.029ms | native |
| string/concat-long | 0.004ms | 0.004ms | 0.006ms | 0.003ms | native |
| string/indexOf | 0.019ms | 0.009ms | 0.014ms | 0.012ms | gc-native |
| string/includes | 0.019ms | 0.009ms | 0.015ms | 0.012ms | gc-native |
| string/split | 0.425ms | 0.315ms | 0.432ms | 0.249ms | native |
| string/replace | 0.106ms | 0.059ms | 0.079ms | 0.048ms | native |
| string/case-convert | 0.056ms | 0.075ms | 0.091ms | 0.081ms | js |
| string/substring | 0.103ms | 0.055ms | 0.087ms | 0.060ms | gc-native |
| string/trim | 0.170ms | 0.200ms | 0.232ms | 0.132ms | native |
| string/startsWith-endsWith | 0.401ms | 0.240ms | 0.177ms | 0.102ms | native |
| array/push-pop | 1.53ms | 0.510ms | 0.080ms | 0.080ms | native |
| array/sort-i32 | 0.791ms | 0.709ms | 0.632ms | 0.564ms | native |
| array/map-filter | 0.128ms | 0.073ms | 0.054ms | 0.040ms | native |
| array/reduce | 2.28ms | 0.535ms | 0.173ms | 0.175ms | linear-memory |
| array/indexOf | 3.95ms | 5.09ms | 3.53ms | 3.34ms | native |
| array/slice | 0.027ms | 0.029ms | 0.011ms | 0.010ms | native |
| array/reverse | 7.84ms | 3.33ms | 5.07ms | 5.46ms | gc-native |
| array/forEach | 0.051ms | 0.021ms | 0.017ms | 0.017ms | native |
| array/find | 0.254ms | 0.364ms | 0.213ms | 0.206ms | native |
| dom/create-elements | 0.036ms | 0.037ms | 0.039ms | — | js |
| dom/set-attributes | 0.106ms | 0.096ms | 0.095ms | — | linear-memory |
| dom/read-attributes | 0.058ms | 0.064ms | 0.064ms | — | js |
| dom/modify-text | 0.031ms | 0.033ms | 0.033ms | — | js |
| mixed/csv-parse | 0.485ms | 0.506ms | 0.620ms | 0.464ms | native |
| mixed/text-search | 0.439ms | 0.365ms | 0.457ms | 0.244ms | native |
| mixed/fibonacci | 0.120ms | 0.034ms | 0.034ms | 0.037ms | linear-memory |
| mixed/matrix-multiply | 0.162ms | 0.067ms | 0.051ms | 0.044ms | native |
| mixed/sieve | 1.71ms | 0.764ms | 0.623ms | 0.339ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.46 | 16.92 | 5.56 | 2.90 |
| string/concat-long | 1000 | 3.58 | 4.20 | 5.51 | 3.27 |
| string/indexOf | 1000 | 19.22 | 9.09 | 14.03 | 11.67 |
| string/includes | 1000 | 19.33 | 9.20 | 14.63 | 11.99 |
| string/split | 10000 | 42.53 | 31.45 | 43.16 | 24.86 |
| string/replace | 1000 | 105.64 | 59.43 | 78.89 | 47.57 |
| string/case-convert | 2000 | 27.82 | 37.66 | 45.69 | 40.26 |
| string/substring | 10000 | 10.26 | 5.51 | 8.70 | 6.01 |
| string/trim | 10000 | 16.95 | 19.95 | 23.15 | 13.19 |
| string/startsWith-endsWith | 20000 | 20.05 | 12.00 | 8.87 | 5.08 |
| array/map-filter | 30000 | 4.26 | 2.44 | 1.82 | 1.33 |
| array/indexOf | 1000 | 3953.82 | 5087.69 | 3529.29 | 3335.21 |
| dom/create-elements | 2000 | 18.19 | 18.43 | 19.49 | — |
| dom/set-attributes | 6000 | 17.71 | 15.97 | 15.89 | — |
| dom/read-attributes | 3000 | 19.17 | 21.49 | 21.37 | — |
| dom/modify-text | 2000 | 15.56 | 16.60 | 16.32 | — |
| mixed/csv-parse | 11000 | 44.08 | 45.99 | 56.38 | 42.15 |
| mixed/text-search | 40000 | 10.98 | 9.13 | 11.41 | 6.09 |
| mixed/fibonacci | 10000 | 12.03 | 3.42 | 3.42 | 3.73 |
| mixed/matrix-multiply | 125000 | 1.29 | 0.53 | 0.41 | 0.35 |
| mixed/sieve | 200000 | 8.56 | 3.82 | 3.11 | 1.70 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.89x slower | 1.61x slower | 1.19x faster |
| string/concat-long | 1.17x slower | 1.54x slower | 1.09x faster |
| string/indexOf | 2.11x faster | 1.37x faster | 1.65x faster |
| string/includes | 2.10x faster | 1.32x faster | 1.61x faster |
| string/split | 1.35x faster | 1.01x slower | 1.71x faster |
| string/replace | 1.78x faster | 1.34x faster | 2.22x faster |
| string/case-convert | 1.35x slower | 1.64x slower | 1.45x slower |
| string/substring | 1.86x faster | 1.18x faster | 1.71x faster |
| string/trim | 1.18x slower | 1.37x slower | 1.29x faster |
| string/startsWith-endsWith | 1.67x faster | 2.26x faster | 3.95x faster |
| array/push-pop | 3.00x faster | 19.14x faster | 19.21x faster |
| array/sort-i32 | 1.12x faster | 1.25x faster | 1.40x faster |
| array/map-filter | 1.75x faster | 2.35x faster | 3.19x faster |
| array/reduce | 4.26x faster | 13.15x faster | 13.01x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.19x faster |
| array/slice | 1.08x slower | 2.37x faster | 2.76x faster |
| array/reverse | 2.35x faster | 1.55x faster | 1.43x faster |
| array/forEach | 2.40x faster | 3.03x faster | 3.05x faster |
| array/find | 1.43x slower | 1.19x faster | 1.23x faster |
| dom/create-elements | 1.01x slower | 1.07x slower | — |
| dom/set-attributes | 1.11x faster | 1.11x faster | — |
| dom/read-attributes | 1.12x slower | 1.11x slower | — |
| dom/modify-text | 1.07x slower | 1.05x slower | — |
| mixed/csv-parse | 1.04x slower | 1.28x slower | 1.05x faster |
| mixed/text-search | 1.20x faster | 1.04x slower | 1.80x faster |
| mixed/fibonacci | 3.52x faster | 3.52x faster | 3.23x faster |
| mixed/matrix-multiply | 2.42x faster | 3.16x faster | 3.67x faster |
| mixed/sieve | 2.24x faster | 2.75x faster | 5.04x faster |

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
| string/concat-short | 476.9ms | 107.1ms | 142.5ms | 831.1ms | 115.7ms | 85.67ms |
| string/concat-long | 241.7ms | 59.61ms | 196.8ms | 424.5ms | 180.2ms | 96.72ms |
| string/indexOf | 137.9ms | 52.06ms | 154.6ms | 371.8ms | 159.9ms | 102.9ms |
| string/includes | 122.0ms | 52.63ms | 139.2ms | 370.9ms | 138.7ms | 103.2ms |
| string/split | 537.7ms | 4306.7ms | 473.2ms | 2287.2ms | 502.1ms | 4793.6ms |
| string/replace | 417.6ms | 7341.5ms | 457.2ms | 2119.2ms | 411.8ms | 4276.7ms |
| string/case-convert | 253.1ms | 4673.6ms | 290.9ms | 2033.0ms | 306.7ms | 7660.0ms |
| string/substring | 130.5ms | 39.07ms | 138.1ms | 286.6ms | 127.1ms | 88.41ms |
| string/trim | 249.9ms | 10525.7ms | 286.0ms | 1869.7ms | 264.5ms | 7244.2ms |
| string/startsWith-endsWith | 218.5ms | 4365.2ms | 248.6ms | 1845.7ms | 247.4ms | 10554.7ms |
| array/push-pop | 45.04ms | 32.28ms | 30.88ms | 104.4ms | 30.27ms | 28.34ms |
| array/sort-i32 | 69.45ms | 31.97ms | 54.85ms | 148.3ms | 55.80ms | 35.54ms |
| array/map-filter | 59.75ms | 34.25ms | 65.15ms | 134.5ms | 50.46ms | 37.71ms |
| array/reduce | 36.94ms | 32.61ms | 33.78ms | 105.0ms | 35.53ms | 24.51ms |
| array/indexOf | 47.41ms | 25.64ms | 38.52ms | 111.2ms | 42.25ms | 28.03ms |
| array/slice | 39.94ms | 27.28ms | 40.11ms | 231.0ms | 44.73ms | 60.12ms |
| array/reverse | 34.08ms | 27.87ms | 33.79ms | 111.2ms | 33.29ms | 29.20ms |
| array/forEach | 41.53ms | 23.77ms | 34.41ms | 108.7ms | 34.85ms | 26.13ms |
| array/find | 57.53ms | 127.7ms | 59.67ms | 392.3ms | 59.10ms | 187.4ms |
| dom/create-elements | 565.5ms | 4839.6ms | 124.2ms | 22.34ms | — | — |
| dom/set-attributes | 354.3ms | 6859.1ms | 119.9ms | 24.22ms | — | — |
| dom/read-attributes | 118.7ms | 4813.0ms | 128.0ms | 23.07ms | — | — |
| dom/modify-text | 104.2ms | 10272.5ms | 117.2ms | 22.98ms | — | — |
| mixed/csv-parse | 492.5ms | 4715.3ms | 505.4ms | 2560.1ms | 544.1ms | 4535.0ms |
| mixed/text-search | 352.4ms | 10538.7ms | 452.7ms | 1873.7ms | 401.2ms | 7182.5ms |
| mixed/fibonacci | 101.7ms | 21.80ms | 86.37ms | 96.49ms | 84.41ms | 21.78ms |
| mixed/matrix-multiply | 85.13ms | 32.81ms | 76.78ms | 308.3ms | 67.96ms | 70.75ms |
| mixed/sieve | 81.45ms | 41.41ms | 74.92ms | 285.3ms | 80.02ms | 70.90ms |
