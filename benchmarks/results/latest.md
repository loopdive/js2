# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.054ms | 0.156ms | 0.047ms | 0.035ms | native |
| string/concat-long | 0.005ms | 0.007ms | 0.004ms | 0.003ms | native |
| string/indexOf | 0.016ms | 0.008ms | 0.010ms | 0.009ms | gc-native |
| string/includes | 0.016ms | 0.008ms | 0.010ms | 0.010ms | gc-native |
| string/split | 0.324ms | 0.427ms | 0.317ms | 0.223ms | native |
| string/replace | 0.096ms | 0.061ms | 0.064ms | 0.039ms | native |
| string/case-convert | 0.049ms | 0.077ms | 0.083ms | 0.078ms | js |
| string/substring | 0.105ms | 0.062ms | 0.075ms | 0.051ms | native |
| string/trim | 0.151ms | 0.232ms | 0.217ms | 0.126ms | native |
| string/startsWith-endsWith | 0.460ms | 0.259ms | 0.183ms | 0.110ms | native |
| array/push-pop | 1.52ms | 0.500ms | 0.107ms | 0.105ms | native |
| array/sort-i32 | 0.617ms | 0.648ms | 0.617ms | 0.558ms | native |
| array/map-filter | 0.139ms | 0.089ms | 0.057ms | 0.044ms | native |
| array/reduce | 1.49ms | 0.501ms | 0.169ms | 0.168ms | native |
| array/indexOf | 5.14ms | 5.92ms | 5.07ms | 5.23ms | linear-memory |
| array/slice | 0.044ms | 0.041ms | 0.006ms | 0.005ms | native |
| array/reverse | 8.08ms | 3.64ms | 4.18ms | 5.04ms | gc-native |
| array/forEach | 0.059ms | 0.020ms | 0.017ms | 0.017ms | native |
| array/find | 0.286ms | 0.449ms | 0.285ms | 0.245ms | native |
| dom/create-elements | 0.063ms | 0.064ms | 0.064ms | — | js |
| dom/set-attributes | 0.130ms | 0.100ms | 0.097ms | — | linear-memory |
| dom/read-attributes | 0.071ms | 0.069ms | 0.068ms | — | linear-memory |
| dom/modify-text | 0.062ms | 0.063ms | 0.061ms | — | linear-memory |
| mixed/csv-parse | 0.385ms | 1.09ms | 0.529ms | 0.414ms | js |
| mixed/text-search | 0.427ms | 0.407ms | 0.449ms | 0.252ms | native |
| mixed/fibonacci | 0.131ms | 0.035ms | 0.035ms | 0.037ms | gc-native |
| mixed/matrix-multiply | 0.182ms | 0.082ms | 0.060ms | 0.047ms | native |
| mixed/sieve | 1.67ms | 0.771ms | 0.654ms | 0.444ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 5.40 | 15.59 | 4.67 | 3.53 |
| string/concat-long | 1000 | 5.32 | 6.68 | 4.46 | 2.84 |
| string/indexOf | 1000 | 15.56 | 8.22 | 10.25 | 9.44 |
| string/includes | 1000 | 15.51 | 8.36 | 10.33 | 9.97 |
| string/split | 10000 | 32.43 | 42.66 | 31.66 | 22.34 |
| string/replace | 1000 | 96.25 | 60.62 | 64.49 | 38.51 |
| string/case-convert | 2000 | 24.58 | 38.48 | 41.68 | 39.08 |
| string/substring | 10000 | 10.47 | 6.23 | 7.49 | 5.06 |
| string/trim | 10000 | 15.10 | 23.17 | 21.66 | 12.58 |
| string/startsWith-endsWith | 20000 | 22.98 | 12.97 | 9.14 | 5.51 |
| array/map-filter | 30000 | 4.62 | 2.96 | 1.90 | 1.47 |
| array/indexOf | 1000 | 5136.91 | 5920.89 | 5066.84 | 5228.41 |
| dom/create-elements | 2000 | 31.63 | 32.16 | 32.20 | — |
| dom/set-attributes | 6000 | 21.66 | 16.60 | 16.12 | — |
| dom/read-attributes | 3000 | 23.71 | 23.12 | 22.65 | — |
| dom/modify-text | 2000 | 30.76 | 31.70 | 30.36 | — |
| mixed/csv-parse | 11000 | 34.99 | 99.01 | 48.06 | 37.66 |
| mixed/text-search | 40000 | 10.68 | 10.18 | 11.23 | 6.30 |
| mixed/fibonacci | 10000 | 13.05 | 3.50 | 3.51 | 3.67 |
| mixed/matrix-multiply | 125000 | 1.46 | 0.66 | 0.48 | 0.37 |
| mixed/sieve | 200000 | 8.37 | 3.85 | 3.27 | 2.22 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 2.89x slower | 1.16x faster | 1.53x faster |
| string/concat-long | 1.26x slower | 1.19x faster | 1.87x faster |
| string/indexOf | 1.89x faster | 1.52x faster | 1.65x faster |
| string/includes | 1.86x faster | 1.50x faster | 1.56x faster |
| string/split | 1.32x slower | 1.02x faster | 1.45x faster |
| string/replace | 1.59x faster | 1.49x faster | 2.50x faster |
| string/case-convert | 1.57x slower | 1.70x slower | 1.59x slower |
| string/substring | 1.68x faster | 1.40x faster | 2.07x faster |
| string/trim | 1.53x slower | 1.43x slower | 1.20x faster |
| string/startsWith-endsWith | 1.77x faster | 2.51x faster | 4.17x faster |
| array/push-pop | 3.05x faster | 14.25x faster | 14.51x faster |
| array/sort-i32 | 1.05x slower | 1.00x slower | 1.11x faster |
| array/map-filter | 1.56x faster | 2.43x faster | 3.14x faster |
| array/reduce | 2.97x faster | 8.80x faster | 8.89x faster |
| array/indexOf | 1.15x slower | 1.01x faster | 1.02x slower |
| array/slice | 1.08x faster | 7.14x faster | 8.61x faster |
| array/reverse | 2.22x faster | 1.93x faster | 1.60x faster |
| array/forEach | 2.97x faster | 3.44x faster | 3.49x faster |
| array/find | 1.57x slower | 1.00x faster | 1.16x faster |
| dom/create-elements | 1.02x slower | 1.02x slower | — |
| dom/set-attributes | 1.30x faster | 1.34x faster | — |
| dom/read-attributes | 1.03x faster | 1.05x faster | — |
| dom/modify-text | 1.03x slower | 1.01x faster | — |
| mixed/csv-parse | 2.83x slower | 1.37x slower | 1.08x slower |
| mixed/text-search | 1.05x faster | 1.05x slower | 1.70x faster |
| mixed/fibonacci | 3.73x faster | 3.72x faster | 3.56x faster |
| mixed/matrix-multiply | 2.23x faster | 3.06x faster | 3.90x faster |
| mixed/sieve | 2.17x faster | 2.56x faster | 3.77x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.8KB | 38.7KB |
| string/concat-long | 1.3KB | 9.5KB | 42.7KB |
| string/indexOf | 593B | 6.9KB | 38.7KB |
| string/includes | 602B | 7.0KB | 38.7KB |
| string/split | 50.0KB | 104.2KB | 150.7KB |
| string/replace | 49.5KB | 88.5KB | 130.7KB |
| string/case-convert | 50.8KB | 94.4KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.3KB | 77.2KB | 114.7KB |
| string/startsWith-endsWith | 40.6KB | 78.3KB | 114.7KB |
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
| mixed/csv-parse | 58.1KB | 129.3KB | 178.7KB |
| mixed/text-search | 47.0KB | 95.7KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 390.5ms | 142.7ms | 128.7ms | 3592.5ms | 97.02ms | 72.67ms |
| string/concat-long | 235.3ms | 49.10ms | 185.2ms | 340.4ms | 168.0ms | 89.67ms |
| string/indexOf | 154.8ms | 38.09ms | 150.7ms | 308.1ms | 144.9ms | 88.50ms |
| string/includes | 140.7ms | 36.44ms | 142.0ms | 292.5ms | 135.3ms | 90.77ms |
| string/split | 527.3ms | 3834.7ms | 455.5ms | 1949.1ms | 402.6ms | 3659.5ms |
| string/replace | 345.9ms | 3806.8ms | 389.4ms | 1887.1ms | 373.2ms | 9103.1ms |
| string/case-convert | 281.3ms | 9406.0ms | 293.1ms | 1751.6ms | 293.5ms | 2048.2ms |
| string/substring | 107.6ms | 33.24ms | 119.7ms | 240.7ms | 118.7ms | 72.63ms |
| string/trim | 202.0ms | 3793.6ms | 226.8ms | 1621.0ms | 236.0ms | 9180.3ms |
| string/startsWith-endsWith | 204.5ms | 3942.2ms | 229.9ms | 1647.1ms | 233.5ms | 3947.3ms |
| array/push-pop | 46.41ms | 24.22ms | 34.61ms | 83.19ms | 33.18ms | 21.40ms |
| array/sort-i32 | 73.15ms | 24.38ms | 54.74ms | 114.2ms | 49.48ms | 28.15ms |
| array/map-filter | 59.27ms | 28.50ms | 52.88ms | 105.3ms | 51.57ms | 29.99ms |
| array/reduce | 36.97ms | 25.50ms | 37.09ms | 83.57ms | 40.29ms | 21.15ms |
| array/indexOf | 41.69ms | 19.60ms | 40.55ms | 84.37ms | 40.48ms | 23.12ms |
| array/slice | 39.89ms | 21.26ms | 42.83ms | 189.1ms | 42.05ms | 50.97ms |
| array/reverse | 41.97ms | 22.13ms | 38.68ms | 91.68ms | 39.77ms | 24.64ms |
| array/forEach | 40.26ms | 19.03ms | 39.48ms | 87.95ms | 36.52ms | 20.70ms |
| array/find | 60.54ms | 126.3ms | 60.49ms | 350.9ms | 58.61ms | 172.4ms |
| dom/create-elements | 315.4ms | 3491.9ms | 120.2ms | 17.38ms | — | — |
| dom/set-attributes | 361.1ms | 3541.4ms | 134.5ms | 18.41ms | — | — |
| dom/read-attributes | 126.8ms | 9181.0ms | 121.6ms | 18.44ms | — | — |
| dom/modify-text | 108.6ms | 1712.2ms | 112.4ms | 17.99ms | — | — |
| mixed/csv-parse | 447.2ms | 3830.0ms | 524.7ms | 2176.7ms | 463.8ms | 9427.1ms |
| mixed/text-search | 373.5ms | 3813.1ms | 414.4ms | 1663.6ms | 387.3ms | 3883.4ms |
| mixed/fibonacci | 96.61ms | 18.09ms | 77.57ms | 71.07ms | 76.71ms | 15.98ms |
| mixed/matrix-multiply | 81.27ms | 26.88ms | 83.10ms | 250.5ms | 66.49ms | 60.34ms |
| mixed/sieve | 75.87ms | 35.29ms | 74.87ms | 249.1ms | 74.25ms | 60.19ms |
