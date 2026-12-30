# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.050ms | 0.187ms | 0.054ms | 0.036ms | native |
| string/concat-long | 0.005ms | 0.006ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.018ms | 0.009ms | 0.012ms | 0.011ms | gc-native |
| string/includes | 0.018ms | 0.009ms | 0.012ms | 0.011ms | gc-native |
| string/split | 0.411ms | 0.446ms | 0.386ms | 0.255ms | native |
| string/replace | 0.111ms | 0.071ms | 0.079ms | 0.045ms | native |
| string/case-convert | 0.057ms | 0.084ms | 0.100ms | 0.087ms | js |
| string/substring | 0.101ms | 0.071ms | 0.084ms | 0.055ms | native |
| string/trim | 0.160ms | 0.220ms | 0.252ms | 0.130ms | native |
| string/startsWith-endsWith | 0.430ms | 0.243ms | 0.228ms | 0.110ms | native |
| array/push-pop | 1.61ms | 0.481ms | 0.088ms | 0.088ms | native |
| array/sort-i32 | 0.723ms | 0.613ms | 0.563ms | 0.519ms | native |
| array/map-filter | 0.151ms | 0.089ms | 0.060ms | 0.045ms | native |
| array/reduce | 2.13ms | 0.542ms | 0.204ms | 0.204ms | linear-memory |
| array/indexOf | 4.84ms | 5.55ms | 4.50ms | 4.67ms | linear-memory |
| array/slice | 0.044ms | 0.040ms | 0.006ms | 0.005ms | native |
| array/reverse | 7.27ms | 3.72ms | 5.44ms | 5.80ms | gc-native |
| array/forEach | 0.080ms | 0.026ms | 0.020ms | 0.020ms | native |
| array/find | 0.268ms | 0.402ms | 0.253ms | 0.209ms | native |
| dom/create-elements | 0.066ms | 0.063ms | 0.061ms | — | linear-memory |
| dom/set-attributes | 0.137ms | 0.112ms | 0.110ms | — | linear-memory |
| dom/read-attributes | 0.073ms | 0.074ms | 0.075ms | — | js |
| dom/modify-text | 0.058ms | 0.060ms | 0.059ms | — | js |
| mixed/csv-parse | 0.497ms | 0.628ms | 0.604ms | 0.482ms | native |
| mixed/text-search | 0.394ms | 1.78ms | 0.519ms | 0.298ms | native |
| mixed/fibonacci | 0.133ms | 0.033ms | 0.033ms | 0.033ms | gc-native |
| mixed/matrix-multiply | 0.209ms | 0.089ms | 0.066ms | 0.059ms | native |
| mixed/sieve | 1.68ms | 0.809ms | 0.606ms | 0.421ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 5.02 | 18.69 | 5.41 | 3.60 |
| string/concat-long | 1000 | 5.01 | 6.16 | 5.05 | 2.74 |
| string/indexOf | 1000 | 18.13 | 8.84 | 12.05 | 10.98 |
| string/includes | 1000 | 18.34 | 8.96 | 12.03 | 11.42 |
| string/split | 10000 | 41.10 | 44.58 | 38.62 | 25.53 |
| string/replace | 1000 | 110.51 | 70.53 | 79.29 | 45.45 |
| string/case-convert | 2000 | 28.51 | 41.89 | 50.13 | 43.65 |
| string/substring | 10000 | 10.14 | 7.13 | 8.39 | 5.50 |
| string/trim | 10000 | 16.04 | 22.05 | 25.24 | 12.99 |
| string/startsWith-endsWith | 20000 | 21.52 | 12.16 | 11.40 | 5.52 |
| array/map-filter | 30000 | 5.02 | 2.96 | 2.00 | 1.48 |
| array/indexOf | 1000 | 4841.85 | 5548.48 | 4504.52 | 4670.01 |
| dom/create-elements | 2000 | 33.05 | 31.63 | 30.41 | — |
| dom/set-attributes | 6000 | 22.81 | 18.59 | 18.37 | — |
| dom/read-attributes | 3000 | 24.37 | 24.52 | 24.84 | — |
| dom/modify-text | 2000 | 29.17 | 29.78 | 29.55 | — |
| mixed/csv-parse | 11000 | 45.22 | 57.11 | 54.91 | 43.82 |
| mixed/text-search | 40000 | 9.84 | 44.58 | 12.98 | 7.44 |
| mixed/fibonacci | 10000 | 13.31 | 3.28 | 3.31 | 3.35 |
| mixed/matrix-multiply | 125000 | 1.68 | 0.71 | 0.53 | 0.47 |
| mixed/sieve | 200000 | 8.40 | 4.05 | 3.03 | 2.10 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 3.72x slower | 1.08x slower | 1.40x faster |
| string/concat-long | 1.23x slower | 1.01x slower | 1.83x faster |
| string/indexOf | 2.05x faster | 1.50x faster | 1.65x faster |
| string/includes | 2.05x faster | 1.52x faster | 1.61x faster |
| string/split | 1.08x slower | 1.06x faster | 1.61x faster |
| string/replace | 1.57x faster | 1.39x faster | 2.43x faster |
| string/case-convert | 1.47x slower | 1.76x slower | 1.53x slower |
| string/substring | 1.42x faster | 1.21x faster | 1.84x faster |
| string/trim | 1.37x slower | 1.57x slower | 1.24x faster |
| string/startsWith-endsWith | 1.77x faster | 1.89x faster | 3.90x faster |
| array/push-pop | 3.36x faster | 18.32x faster | 18.36x faster |
| array/sort-i32 | 1.18x faster | 1.28x faster | 1.39x faster |
| array/map-filter | 1.70x faster | 2.52x faster | 3.38x faster |
| array/reduce | 3.92x faster | 10.44x faster | 10.41x faster |
| array/indexOf | 1.15x slower | 1.07x faster | 1.04x faster |
| array/slice | 1.09x faster | 7.10x faster | 8.25x faster |
| array/reverse | 1.96x faster | 1.34x faster | 1.25x faster |
| array/forEach | 3.15x faster | 3.99x faster | 4.00x faster |
| array/find | 1.50x slower | 1.06x faster | 1.29x faster |
| dom/create-elements | 1.05x faster | 1.09x faster | — |
| dom/set-attributes | 1.23x faster | 1.24x faster | — |
| dom/read-attributes | 1.01x slower | 1.02x slower | — |
| dom/modify-text | 1.02x slower | 1.01x slower | — |
| mixed/csv-parse | 1.26x slower | 1.21x slower | 1.03x faster |
| mixed/text-search | 4.53x slower | 1.32x slower | 1.32x faster |
| mixed/fibonacci | 4.06x faster | 4.03x faster | 3.98x faster |
| mixed/matrix-multiply | 2.36x faster | 3.18x faster | 3.55x faster |
| mixed/sieve | 2.08x faster | 2.77x faster | 3.99x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.8KB | 38.7KB |
| string/concat-long | 1.3KB | 9.5KB | 42.7KB |
| string/indexOf | 593B | 7.0KB | 38.7KB |
| string/includes | 602B | 7.0KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 150.7KB |
| string/replace | 49.6KB | 88.6KB | 134.7KB |
| string/case-convert | 50.9KB | 94.5KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.4KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.5KB | 114.7KB |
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
| mixed/csv-parse | 58.2KB | 129.5KB | 178.7KB |
| mixed/text-search | 47.1KB | 95.9KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 449.8ms | 113.6ms | 139.7ms | 3699.8ms | 111.9ms | 83.87ms |
| string/concat-long | 245.2ms | 50.56ms | 202.0ms | 374.0ms | 179.8ms | 90.02ms |
| string/indexOf | 158.3ms | 39.89ms | 162.4ms | 329.3ms | 160.2ms | 89.31ms |
| string/includes | 147.2ms | 39.56ms | 136.6ms | 310.6ms | 138.2ms | 80.09ms |
| string/split | 566.9ms | 1896.8ms | 508.8ms | 2234.4ms | 543.6ms | 4145.5ms |
| string/replace | 440.4ms | 6402.1ms | 475.2ms | 2038.0ms | 418.4ms | 6281.3ms |
| string/case-convert | 272.7ms | 6397.5ms | 298.5ms | 1941.5ms | 306.1ms | 6469.6ms |
| string/substring | 106.9ms | 31.71ms | 126.2ms | 249.7ms | 130.8ms | 79.05ms |
| string/trim | 218.1ms | 6234.1ms | 261.8ms | 1753.6ms | 270.9ms | 6750.0ms |
| string/startsWith-endsWith | 222.6ms | 3787.8ms | 256.8ms | 1753.8ms | 252.6ms | 6594.5ms |
| array/push-pop | 49.48ms | 26.90ms | 37.07ms | 84.56ms | 35.35ms | 22.15ms |
| array/sort-i32 | 72.69ms | 28.17ms | 54.32ms | 122.0ms | 58.03ms | 34.02ms |
| array/map-filter | 66.15ms | 28.56ms | 54.23ms | 107.8ms | 53.40ms | 32.20ms |
| array/reduce | 39.82ms | 31.97ms | 41.45ms | 87.56ms | 40.27ms | 21.04ms |
| array/indexOf | 51.67ms | 21.07ms | 43.34ms | 86.63ms | 42.65ms | 22.54ms |
| array/slice | 42.34ms | 22.53ms | 42.89ms | 189.8ms | 46.25ms | 53.10ms |
| array/reverse | 39.37ms | 22.46ms | 36.59ms | 90.65ms | 39.12ms | 24.80ms |
| array/forEach | 44.08ms | 18.82ms | 39.86ms | 90.15ms | 44.18ms | 22.43ms |
| array/find | 74.34ms | 129.1ms | 61.66ms | 346.5ms | 67.58ms | 160.7ms |
| dom/create-elements | 341.7ms | 1654.8ms | 139.9ms | 17.19ms | — | — |
| dom/set-attributes | 361.3ms | 1557.7ms | 123.2ms | 17.88ms | — | — |
| dom/read-attributes | 129.6ms | 6251.7ms | 132.3ms | 20.48ms | — | — |
| dom/modify-text | 120.4ms | 6093.7ms | 119.1ms | 16.86ms | — | — |
| mixed/csv-parse | 516.4ms | 6501.0ms | 528.3ms | 2455.9ms | 587.9ms | 1969.1ms |
| mixed/text-search | 371.8ms | 1850.4ms | 464.2ms | 1794.0ms | 434.2ms | 1927.4ms |
| mixed/fibonacci | 109.3ms | 18.39ms | 88.97ms | 75.68ms | 88.13ms | 17.85ms |
| mixed/matrix-multiply | 88.83ms | 31.44ms | 87.84ms | 264.0ms | 71.91ms | 64.57ms |
| mixed/sieve | 92.28ms | 41.80ms | 82.30ms | 258.4ms | 91.39ms | 66.33ms |
