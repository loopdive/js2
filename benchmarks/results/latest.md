# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.035ms | 0.136ms | 0.037ms | 0.029ms | native |
| string/concat-long | 0.003ms | 0.004ms | 0.004ms | 0.002ms | native |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | 0.007ms | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.008ms | 0.008ms | gc-native |
| string/split | 0.277ms | 0.322ms | 0.240ms | 0.161ms | native |
| string/replace | 0.066ms | 0.048ms | 0.052ms | 0.031ms | native |
| string/case-convert | 0.043ms | 0.060ms | 0.067ms | 0.065ms | js |
| string/substring | 0.079ms | 0.051ms | 0.059ms | 0.041ms | native |
| string/trim | 0.112ms | 0.183ms | 0.159ms | 0.094ms | native |
| string/startsWith-endsWith | 0.391ms | 0.196ms | 0.136ms | 0.074ms | native |
| array/push-pop | 1.09ms | 0.371ms | 0.071ms | 0.069ms | native |
| array/sort-i32 | 0.488ms | 0.529ms | 0.509ms | 0.452ms | native |
| array/map-filter | 0.102ms | 0.069ms | 0.045ms | 0.035ms | native |
| array/reduce | 1.68ms | 0.372ms | 0.122ms | 0.120ms | native |
| array/indexOf | 4.21ms | 4.82ms | 4.14ms | 4.29ms | linear-memory |
| array/slice | 0.019ms | 0.032ms | 0.004ms | 0.004ms | native |
| array/reverse | 5.35ms | 2.95ms | 3.50ms | 3.92ms | gc-native |
| array/forEach | 0.046ms | 0.017ms | 0.012ms | 0.012ms | native |
| array/find | 0.227ms | 0.359ms | 0.226ms | 0.170ms | native |
| dom/create-elements | 0.039ms | 0.053ms | 0.038ms | — | linear-memory |
| dom/set-attributes | 0.097ms | 0.075ms | 0.075ms | — | linear-memory |
| dom/read-attributes | 0.057ms | 0.057ms | 0.055ms | — | linear-memory |
| dom/modify-text | 0.040ms | 0.043ms | 0.044ms | — | js |
| mixed/csv-parse | 0.648ms | 0.511ms | 0.374ms | 0.288ms | native |
| mixed/text-search | 0.329ms | 0.299ms | 0.334ms | 0.181ms | native |
| mixed/fibonacci | 0.107ms | 0.029ms | 0.029ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.148ms | 0.067ms | 0.048ms | 0.038ms | native |
| mixed/sieve | 1.30ms | 0.597ms | 0.504ms | 0.346ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.46 | 13.62 | 3.67 | 2.89 |
| string/concat-long | 1000 | 3.14 | 3.91 | 3.65 | 2.40 |
| string/indexOf | 1000 | 12.35 | 6.91 | 8.28 | 7.47 |
| string/includes | 1000 | 12.29 | 7.03 | 8.28 | 7.91 |
| string/split | 10000 | 27.68 | 32.25 | 23.99 | 16.10 |
| string/replace | 1000 | 65.99 | 48.29 | 52.13 | 30.64 |
| string/case-convert | 2000 | 21.49 | 30.09 | 33.70 | 32.28 |
| string/substring | 10000 | 7.88 | 5.14 | 5.93 | 4.07 |
| string/trim | 10000 | 11.18 | 18.27 | 15.86 | 9.43 |
| string/startsWith-endsWith | 20000 | 19.54 | 9.80 | 6.82 | 3.70 |
| array/map-filter | 30000 | 3.40 | 2.32 | 1.50 | 1.16 |
| array/indexOf | 1000 | 4209.90 | 4823.53 | 4138.98 | 4286.41 |
| dom/create-elements | 2000 | 19.38 | 26.43 | 19.02 | — |
| dom/set-attributes | 6000 | 16.19 | 12.52 | 12.49 | — |
| dom/read-attributes | 3000 | 18.89 | 18.88 | 18.22 | — |
| dom/modify-text | 2000 | 20.06 | 21.71 | 21.83 | — |
| mixed/csv-parse | 11000 | 58.91 | 46.44 | 34.02 | 26.19 |
| mixed/text-search | 40000 | 8.23 | 7.48 | 8.36 | 4.53 |
| mixed/fibonacci | 10000 | 10.73 | 2.87 | 2.86 | 3.02 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.53 | 0.38 | 0.31 |
| mixed/sieve | 200000 | 6.48 | 2.99 | 2.52 | 1.73 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 3.94x slower | 1.06x slower | 1.20x faster |
| string/concat-long | 1.24x slower | 1.16x slower | 1.31x faster |
| string/indexOf | 1.79x faster | 1.49x faster | 1.65x faster |
| string/includes | 1.75x faster | 1.48x faster | 1.55x faster |
| string/split | 1.17x slower | 1.15x faster | 1.72x faster |
| string/replace | 1.37x faster | 1.27x faster | 2.15x faster |
| string/case-convert | 1.40x slower | 1.57x slower | 1.50x slower |
| string/substring | 1.53x faster | 1.33x faster | 1.93x faster |
| string/trim | 1.63x slower | 1.42x slower | 1.19x faster |
| string/startsWith-endsWith | 1.99x faster | 2.87x faster | 5.28x faster |
| array/push-pop | 2.94x faster | 15.43x faster | 15.89x faster |
| array/sort-i32 | 1.08x slower | 1.04x slower | 1.08x faster |
| array/map-filter | 1.47x faster | 2.27x faster | 2.93x faster |
| array/reduce | 4.52x faster | 13.78x faster | 14.00x faster |
| array/indexOf | 1.15x slower | 1.02x faster | 1.02x slower |
| array/slice | 1.71x slower | 4.32x faster | 4.90x faster |
| array/reverse | 1.81x faster | 1.53x faster | 1.36x faster |
| array/forEach | 2.66x faster | 3.87x faster | 3.93x faster |
| array/find | 1.58x slower | 1.01x faster | 1.34x faster |
| dom/create-elements | 1.36x slower | 1.02x faster | — |
| dom/set-attributes | 1.29x faster | 1.30x faster | — |
| dom/read-attributes | 1.00x faster | 1.04x faster | — |
| dom/modify-text | 1.08x slower | 1.09x slower | — |
| mixed/csv-parse | 1.27x faster | 1.73x faster | 2.25x faster |
| mixed/text-search | 1.10x faster | 1.02x slower | 1.82x faster |
| mixed/fibonacci | 3.74x faster | 3.75x faster | 3.55x faster |
| mixed/matrix-multiply | 2.23x faster | 3.11x faster | 3.88x faster |
| mixed/sieve | 2.17x faster | 2.57x faster | 3.75x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.0KB | 38.7KB |
| string/concat-long | 1.3KB | 9.6KB | 42.7KB |
| string/indexOf | 593B | 6.9KB | 38.7KB |
| string/includes | 602B | 6.9KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 150.7KB |
| string/replace | 49.5KB | 88.5KB | 126.7KB |
| string/case-convert | 50.8KB | 94.5KB | 126.7KB |
| string/substring | 438B | 6.2KB | 38.7KB |
| string/trim | 39.3KB | 77.2KB | 106.7KB |
| string/startsWith-endsWith | 40.7KB | 78.4KB | 110.7KB |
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
| mixed/csv-parse | 58.1KB | 129.9KB | 178.7KB |
| mixed/text-search | 47.1KB | 96.0KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.6KB | 38.7KB |
| mixed/sieve | 453B | 5.0KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 341.3ms | 80.35ms | 97.90ms | 5877.6ms | 83.32ms | 63.03ms |
| string/concat-long | 179.4ms | 35.87ms | 148.6ms | 282.8ms | 145.5ms | 76.12ms |
| string/indexOf | 110.2ms | 30.97ms | 116.6ms | 258.5ms | 128.9ms | 74.15ms |
| string/includes | 115.5ms | 30.91ms | 114.2ms | 254.8ms | 107.4ms | 73.56ms |
| string/split | 407.7ms | 12049.7ms | 381.1ms | 1603.1ms | 360.1ms | 1495.5ms |
| string/replace | 322.6ms | 1402.4ms | 324.8ms | 1480.3ms | 316.5ms | 6089.1ms |
| string/case-convert | 220.5ms | 6012.4ms | 239.8ms | 1413.0ms | 227.4ms | 1539.6ms |
| string/substring | 98.64ms | 24.66ms | 108.5ms | 198.3ms | 105.8ms | 65.97ms |
| string/trim | 169.7ms | 2876.1ms | 197.0ms | 1273.5ms | 238.0ms | 2815.1ms |
| string/startsWith-endsWith | 187.6ms | 6792.5ms | 231.3ms | 1311.2ms | 203.1ms | 1547.6ms |
| array/push-pop | 36.92ms | 24.02ms | 28.18ms | 67.08ms | 28.58ms | 17.74ms |
| array/sort-i32 | 55.05ms | 20.82ms | 48.72ms | 92.74ms | 39.39ms | 24.97ms |
| array/map-filter | 47.42ms | 21.10ms | 40.92ms | 86.79ms | 48.37ms | 22.41ms |
| array/reduce | 33.51ms | 21.39ms | 28.93ms | 68.90ms | 32.18ms | 26.36ms |
| array/indexOf | 42.80ms | 16.01ms | 32.43ms | 71.35ms | 35.93ms | 18.48ms |
| array/slice | 32.78ms | 18.28ms | 35.58ms | 153.8ms | 35.45ms | 41.14ms |
| array/reverse | 33.88ms | 18.55ms | 30.42ms | 76.82ms | 31.23ms | 22.47ms |
| array/forEach | 32.87ms | 15.50ms | 30.71ms | 72.63ms | 34.84ms | 17.34ms |
| array/find | 48.30ms | 98.60ms | 48.05ms | 264.8ms | 47.83ms | 128.8ms |
| dom/create-elements | 236.4ms | 5804.4ms | 113.4ms | 15.00ms | — | — |
| dom/set-attributes | 282.9ms | 6565.2ms | 96.42ms | 17.10ms | — | — |
| dom/read-attributes | 98.86ms | 1277.2ms | 100.0ms | 16.86ms | — | — |
| dom/modify-text | 82.86ms | 6243.4ms | 89.75ms | 13.87ms | — | — |
| mixed/csv-parse | 361.8ms | 2920.9ms | 360.4ms | 1732.6ms | 334.6ms | 7349.9ms |
| mixed/text-search | 239.7ms | 2891.3ms | 271.1ms | 1301.4ms | 270.5ms | 6868.0ms |
| mixed/fibonacci | 73.75ms | 15.40ms | 58.30ms | 64.17ms | 62.00ms | 15.11ms |
| mixed/matrix-multiply | 64.93ms | 23.50ms | 62.37ms | 205.0ms | 59.26ms | 54.37ms |
| mixed/sieve | 57.68ms | 31.54ms | 57.95ms | 202.5ms | 61.19ms | 50.69ms |
