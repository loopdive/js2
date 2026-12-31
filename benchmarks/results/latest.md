# js2wasm Benchmark Results

Date: 2026-12-31
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.031ms | 0.168ms | 0.056ms | 0.032ms | js |
| string/concat-long | 0.003ms | 0.004ms | 0.006ms | 0.003ms | native |
| string/indexOf | 0.019ms | 0.009ms | 0.014ms | 0.011ms | gc-native |
| string/includes | 0.019ms | 0.009ms | 0.014ms | 0.011ms | gc-native |
| string/split | 0.437ms | 0.310ms | 0.408ms | 0.255ms | native |
| string/replace | 0.106ms | 0.060ms | 0.079ms | 0.045ms | native |
| string/case-convert | 0.056ms | 0.075ms | 0.091ms | 0.081ms | js |
| string/substring | 0.098ms | 0.055ms | 0.089ms | 0.060ms | gc-native |
| string/trim | 0.170ms | 0.198ms | 0.217ms | 0.129ms | native |
| string/startsWith-endsWith | 0.402ms | 0.240ms | 0.177ms | 0.109ms | native |
| array/push-pop | 1.50ms | 0.505ms | 0.079ms | 0.078ms | native |
| array/sort-i32 | 0.794ms | 0.691ms | 0.614ms | 0.559ms | native |
| array/map-filter | 0.127ms | 0.072ms | 0.054ms | 0.040ms | native |
| array/reduce | 2.22ms | 0.533ms | 0.174ms | 0.174ms | native |
| array/indexOf | 3.95ms | 5.09ms | 3.52ms | 3.33ms | native |
| array/slice | 0.025ms | 0.027ms | 0.011ms | 0.010ms | native |
| array/reverse | 7.83ms | 3.34ms | 5.08ms | 5.31ms | gc-native |
| array/forEach | 0.049ms | 0.021ms | 0.017ms | 0.017ms | native |
| array/find | 0.252ms | 0.364ms | 0.213ms | 0.209ms | native |
| dom/create-elements | 0.033ms | 0.037ms | 0.036ms | — | js |
| dom/set-attributes | 0.104ms | 0.095ms | 0.094ms | — | linear-memory |
| dom/read-attributes | 0.057ms | 0.056ms | 0.056ms | — | linear-memory |
| dom/modify-text | 0.029ms | 0.032ms | 0.031ms | — | js |
| mixed/csv-parse | 0.481ms | 0.514ms | 0.621ms | 0.469ms | native |
| mixed/text-search | 0.390ms | 0.365ms | 0.462ms | 0.234ms | native |
| mixed/fibonacci | 0.122ms | 0.034ms | 0.034ms | 0.037ms | gc-native |
| mixed/matrix-multiply | 0.165ms | 0.066ms | 0.051ms | 0.044ms | native |
| mixed/sieve | 1.63ms | 0.750ms | 0.618ms | 0.311ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.11 | 16.82 | 5.64 | 3.16 |
| string/concat-long | 1000 | 3.47 | 3.81 | 5.74 | 3.28 |
| string/indexOf | 1000 | 19.11 | 9.00 | 13.72 | 10.66 |
| string/includes | 1000 | 19.17 | 9.07 | 13.74 | 11.22 |
| string/split | 10000 | 43.71 | 31.02 | 40.78 | 25.46 |
| string/replace | 1000 | 105.52 | 59.55 | 79.11 | 45.20 |
| string/case-convert | 2000 | 27.92 | 37.63 | 45.44 | 40.28 |
| string/substring | 10000 | 9.85 | 5.51 | 8.89 | 6.00 |
| string/trim | 10000 | 16.96 | 19.81 | 21.65 | 12.94 |
| string/startsWith-endsWith | 20000 | 20.10 | 11.99 | 8.86 | 5.46 |
| array/map-filter | 30000 | 4.23 | 2.39 | 1.78 | 1.34 |
| array/indexOf | 1000 | 3947.71 | 5091.56 | 3522.23 | 3330.30 |
| dom/create-elements | 2000 | 16.68 | 18.45 | 17.79 | — |
| dom/set-attributes | 6000 | 17.38 | 15.78 | 15.62 | — |
| dom/read-attributes | 3000 | 18.90 | 18.74 | 18.50 | — |
| dom/modify-text | 2000 | 14.31 | 15.87 | 15.61 | — |
| mixed/csv-parse | 11000 | 43.75 | 46.71 | 56.44 | 42.62 |
| mixed/text-search | 40000 | 9.75 | 9.13 | 11.54 | 5.84 |
| mixed/fibonacci | 10000 | 12.17 | 3.42 | 3.42 | 3.73 |
| mixed/matrix-multiply | 125000 | 1.32 | 0.53 | 0.41 | 0.36 |
| mixed/sieve | 200000 | 8.16 | 3.75 | 3.09 | 1.55 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 5.42x slower | 1.82x slower | 1.02x slower |
| string/concat-long | 1.10x slower | 1.65x slower | 1.06x faster |
| string/indexOf | 2.12x faster | 1.39x faster | 1.79x faster |
| string/includes | 2.11x faster | 1.40x faster | 1.71x faster |
| string/split | 1.41x faster | 1.07x faster | 1.72x faster |
| string/replace | 1.77x faster | 1.33x faster | 2.33x faster |
| string/case-convert | 1.35x slower | 1.63x slower | 1.44x slower |
| string/substring | 1.79x faster | 1.11x faster | 1.64x faster |
| string/trim | 1.17x slower | 1.28x slower | 1.31x faster |
| string/startsWith-endsWith | 1.68x faster | 2.27x faster | 3.68x faster |
| array/push-pop | 2.97x faster | 18.90x faster | 19.11x faster |
| array/sort-i32 | 1.15x faster | 1.29x faster | 1.42x faster |
| array/map-filter | 1.77x faster | 2.37x faster | 3.15x faster |
| array/reduce | 4.17x faster | 12.76x faster | 12.78x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.19x faster |
| array/slice | 1.10x slower | 2.34x faster | 2.55x faster |
| array/reverse | 2.34x faster | 1.54x faster | 1.48x faster |
| array/forEach | 2.36x faster | 2.93x faster | 2.93x faster |
| array/find | 1.44x slower | 1.18x faster | 1.21x faster |
| dom/create-elements | 1.11x slower | 1.07x slower | — |
| dom/set-attributes | 1.10x faster | 1.11x faster | — |
| dom/read-attributes | 1.01x faster | 1.02x faster | — |
| dom/modify-text | 1.11x slower | 1.09x slower | — |
| mixed/csv-parse | 1.07x slower | 1.29x slower | 1.03x faster |
| mixed/text-search | 1.07x faster | 1.18x slower | 1.67x faster |
| mixed/fibonacci | 3.56x faster | 3.56x faster | 3.27x faster |
| mixed/matrix-multiply | 2.49x faster | 3.24x faster | 3.71x faster |
| mixed/sieve | 2.18x faster | 2.64x faster | 5.25x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.1KB | 38.7KB |
| string/concat-long | 1.3KB | 9.7KB | 42.7KB |
| string/indexOf | 593B | 6.9KB | 38.7KB |
| string/includes | 602B | 6.9KB | 38.7KB |
| string/split | 49.5KB | 102.7KB | 158.7KB |
| string/replace | 49.0KB | 86.6KB | 130.7KB |
| string/case-convert | 50.5KB | 92.4KB | 126.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.0KB | 75.4KB | 114.7KB |
| string/startsWith-endsWith | 40.3KB | 76.2KB | 110.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 38.6KB |
| array/map-filter | 625B | 1.4KB | 34.6KB |
| array/reduce | 154B | 481B | 34.6KB |
| array/indexOf | 220B | 559B | 34.6KB |
| array/slice | 222B | 4.0KB | 38.7KB |
| array/reverse | 216B | 572B | 34.6KB |
| array/forEach | 154B | 480B | 34.6KB |
| array/find | 4.1KB | 1.1KB | 42.6KB |
| dom/create-elements | 6.5KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.6KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 57.8KB | 127.7KB | 190.7KB |
| mixed/text-search | 46.6KB | 93.0KB | 146.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.6KB | 42.7KB |
| mixed/sieve | 453B | 5.1KB | 42.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 455.7ms | 108.0ms | 144.8ms | 2372.9ms | 116.2ms | 87.61ms |
| string/concat-long | 232.7ms | 56.78ms | 203.6ms | 410.2ms | 183.6ms | 103.1ms |
| string/indexOf | 168.8ms | 52.75ms | 178.6ms | 411.0ms | 184.2ms | 115.1ms |
| string/includes | 122.6ms | 42.36ms | 145.5ms | 363.1ms | 137.7ms | 101.9ms |
| string/split | 545.2ms | 5009.9ms | 494.5ms | 2277.6ms | 429.7ms | 7292.9ms |
| string/replace | 405.3ms | 4195.1ms | 453.6ms | 2082.3ms | 400.6ms | 10690.8ms |
| string/case-convert | 312.1ms | 2410.9ms | 329.1ms | 1981.5ms | 304.6ms | 4181.8ms |
| string/substring | 133.8ms | 37.55ms | 134.7ms | 285.0ms | 139.2ms | 86.06ms |
| string/trim | 236.4ms | 4157.4ms | 304.0ms | 1827.6ms | 304.3ms | 7425.7ms |
| string/startsWith-endsWith | 269.6ms | 2339.0ms | 293.0ms | 1842.9ms | 268.2ms | 7602.8ms |
| array/push-pop | 38.37ms | 31.37ms | 29.19ms | 103.4ms | 27.93ms | 27.07ms |
| array/sort-i32 | 68.85ms | 29.53ms | 53.93ms | 137.4ms | 47.38ms | 37.75ms |
| array/map-filter | 60.27ms | 31.27ms | 52.02ms | 129.6ms | 47.15ms | 35.44ms |
| array/reduce | 34.96ms | 33.16ms | 32.83ms | 103.0ms | 33.94ms | 26.39ms |
| array/indexOf | 45.84ms | 25.39ms | 36.82ms | 106.5ms | 36.26ms | 26.52ms |
| array/slice | 38.99ms | 27.98ms | 40.91ms | 235.0ms | 39.07ms | 59.51ms |
| array/reverse | 40.98ms | 26.19ms | 33.77ms | 115.7ms | 33.71ms | 28.82ms |
| array/forEach | 35.68ms | 24.58ms | 32.69ms | 106.0ms | 40.87ms | 25.60ms |
| array/find | 54.96ms | 131.0ms | 52.13ms | 387.5ms | 57.79ms | 177.9ms |
| dom/create-elements | 567.5ms | 6959.1ms | 122.8ms | 21.71ms | — | — |
| dom/set-attributes | 372.1ms | 6866.9ms | 124.4ms | 23.51ms | — | — |
| dom/read-attributes | 118.7ms | 10359.0ms | 126.2ms | 21.97ms | — | — |
| dom/modify-text | 103.6ms | 4004.1ms | 115.2ms | 20.70ms | — | — |
| mixed/csv-parse | 483.8ms | 4358.3ms | 503.1ms | 2454.9ms | 465.6ms | 10801.9ms |
| mixed/text-search | 377.3ms | 4673.9ms | 400.7ms | 1844.9ms | 385.0ms | 2455.0ms |
| mixed/fibonacci | 105.8ms | 21.50ms | 90.68ms | 91.26ms | 80.90ms | 20.86ms |
| mixed/matrix-multiply | 89.03ms | 33.83ms | 76.66ms | 295.7ms | 70.85ms | 71.55ms |
| mixed/sieve | 84.60ms | 44.82ms | 78.32ms | 299.7ms | 77.81ms | 72.18ms |
