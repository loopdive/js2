# js2wasm Benchmark Results

Date: 2026-12-30
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.042ms | 0.174ms | 0.056ms | 0.029ms | native |
| string/concat-long | 0.004ms | 0.004ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.019ms | 0.009ms | 0.014ms | 0.012ms | gc-native |
| string/includes | 0.019ms | 0.009ms | 0.014ms | 0.012ms | gc-native |
| string/split | 0.424ms | 0.319ms | 0.422ms | 0.252ms | native |
| string/replace | 0.101ms | 0.073ms | 0.079ms | 0.048ms | native |
| string/case-convert | 0.056ms | 0.076ms | 0.092ms | 0.081ms | js |
| string/substring | 0.099ms | 0.056ms | 0.088ms | 0.060ms | gc-native |
| string/trim | 0.170ms | 0.199ms | 0.231ms | 0.132ms | native |
| string/startsWith-endsWith | 0.401ms | 0.240ms | 0.178ms | 0.103ms | native |
| array/push-pop | 1.59ms | 0.527ms | 0.080ms | 0.080ms | native |
| array/sort-i32 | 0.798ms | 0.698ms | 0.626ms | 0.565ms | native |
| array/map-filter | 0.136ms | 0.073ms | 0.054ms | 0.040ms | native |
| array/reduce | 2.27ms | 0.546ms | 0.174ms | 0.174ms | native |
| array/indexOf | 3.95ms | 5.09ms | 3.53ms | 3.33ms | native |
| array/slice | 0.027ms | 0.030ms | 0.011ms | 0.010ms | native |
| array/reverse | 7.83ms | 3.34ms | 5.07ms | 5.46ms | gc-native |
| array/forEach | 0.053ms | 0.022ms | 0.017ms | 0.017ms | native |
| array/find | 0.257ms | 0.364ms | 0.213ms | 0.205ms | native |
| dom/create-elements | 0.040ms | 0.039ms | 0.038ms | — | linear-memory |
| dom/set-attributes | 0.112ms | 0.102ms | 0.101ms | — | linear-memory |
| dom/read-attributes | 0.062ms | 0.062ms | 0.062ms | — | js |
| dom/modify-text | 0.032ms | 0.034ms | 0.034ms | — | js |
| mixed/csv-parse | 0.487ms | 0.548ms | 0.645ms | 0.464ms | native |
| mixed/text-search | 0.390ms | 0.366ms | 0.460ms | 0.254ms | native |
| mixed/fibonacci | 0.119ms | 0.034ms | 0.034ms | 0.037ms | linear-memory |
| mixed/matrix-multiply | 0.164ms | 0.067ms | 0.051ms | 0.046ms | native |
| mixed/sieve | 1.74ms | 0.764ms | 0.633ms | 0.341ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 4.20 | 17.35 | 5.56 | 2.87 |
| string/concat-long | 1000 | 3.71 | 4.21 | 5.37 | 3.27 |
| string/indexOf | 1000 | 19.23 | 9.16 | 13.64 | 11.67 |
| string/includes | 1000 | 19.27 | 9.46 | 13.63 | 11.95 |
| string/split | 10000 | 42.38 | 31.89 | 42.19 | 25.15 |
| string/replace | 1000 | 100.67 | 73.12 | 79.40 | 47.74 |
| string/case-convert | 2000 | 27.77 | 37.85 | 45.79 | 40.44 |
| string/substring | 10000 | 9.87 | 5.61 | 8.83 | 6.01 |
| string/trim | 10000 | 17.00 | 19.85 | 23.15 | 13.19 |
| string/startsWith-endsWith | 20000 | 20.05 | 11.98 | 8.88 | 5.16 |
| array/map-filter | 30000 | 4.52 | 2.45 | 1.79 | 1.34 |
| array/indexOf | 1000 | 3948.39 | 5089.45 | 3527.39 | 3328.71 |
| dom/create-elements | 2000 | 19.97 | 19.42 | 19.04 | — |
| dom/set-attributes | 6000 | 18.61 | 16.97 | 16.91 | — |
| dom/read-attributes | 3000 | 20.61 | 20.78 | 20.72 | — |
| dom/modify-text | 2000 | 16.22 | 17.07 | 17.11 | — |
| mixed/csv-parse | 11000 | 44.24 | 49.86 | 58.65 | 42.15 |
| mixed/text-search | 40000 | 9.74 | 9.16 | 11.50 | 6.34 |
| mixed/fibonacci | 10000 | 11.89 | 3.43 | 3.42 | 3.73 |
| mixed/matrix-multiply | 125000 | 1.31 | 0.54 | 0.41 | 0.37 |
| mixed/sieve | 200000 | 8.68 | 3.82 | 3.17 | 1.71 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.13x slower | 1.32x slower | 1.47x faster |
| string/concat-long | 1.13x slower | 1.45x slower | 1.14x faster |
| string/indexOf | 2.10x faster | 1.41x faster | 1.65x faster |
| string/includes | 2.04x faster | 1.41x faster | 1.61x faster |
| string/split | 1.33x faster | 1.00x faster | 1.69x faster |
| string/replace | 1.38x faster | 1.27x faster | 2.11x faster |
| string/case-convert | 1.36x slower | 1.65x slower | 1.46x slower |
| string/substring | 1.76x faster | 1.12x faster | 1.64x faster |
| string/trim | 1.17x slower | 1.36x slower | 1.29x faster |
| string/startsWith-endsWith | 1.67x faster | 2.26x faster | 3.89x faster |
| array/push-pop | 3.01x faster | 19.81x faster | 19.92x faster |
| array/sort-i32 | 1.14x faster | 1.27x faster | 1.41x faster |
| array/map-filter | 1.85x faster | 2.52x faster | 3.38x faster |
| array/reduce | 4.15x faster | 13.05x faster | 13.06x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.19x faster |
| array/slice | 1.11x slower | 2.53x faster | 2.78x faster |
| array/reverse | 2.34x faster | 1.54x faster | 1.43x faster |
| array/forEach | 2.38x faster | 3.14x faster | 3.16x faster |
| array/find | 1.42x slower | 1.20x faster | 1.25x faster |
| dom/create-elements | 1.03x faster | 1.05x faster | — |
| dom/set-attributes | 1.10x faster | 1.10x faster | — |
| dom/read-attributes | 1.01x slower | 1.01x slower | — |
| dom/modify-text | 1.05x slower | 1.05x slower | — |
| mixed/csv-parse | 1.13x slower | 1.33x slower | 1.05x faster |
| mixed/text-search | 1.06x faster | 1.18x slower | 1.54x faster |
| mixed/fibonacci | 3.47x faster | 3.48x faster | 3.19x faster |
| mixed/matrix-multiply | 2.44x faster | 3.20x faster | 3.57x faster |
| mixed/sieve | 2.27x faster | 2.74x faster | 5.08x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.0KB | 38.7KB |
| string/concat-long | 1.3KB | 9.6KB | 42.7KB |
| string/indexOf | 593B | 6.9KB | 38.7KB |
| string/includes | 602B | 6.9KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 158.7KB |
| string/replace | 49.5KB | 88.5KB | 134.7KB |
| string/case-convert | 50.8KB | 94.5KB | 126.7KB |
| string/substring | 438B | 6.2KB | 38.7KB |
| string/trim | 39.3KB | 77.2KB | 110.7KB |
| string/startsWith-endsWith | 40.7KB | 78.4KB | 110.7KB |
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
| string/concat-short | 490.2ms | 106.7ms | 149.3ms | 1723.0ms | 107.7ms | 92.06ms |
| string/concat-long | 238.5ms | 54.78ms | 204.6ms | 419.1ms | 185.9ms | 100.6ms |
| string/indexOf | 145.7ms | 51.65ms | 156.4ms | 368.4ms | 170.3ms | 101.1ms |
| string/includes | 125.3ms | 45.05ms | 138.1ms | 363.0ms | 154.8ms | 107.5ms |
| string/split | 561.4ms | 7248.4ms | 477.6ms | 2401.0ms | 459.9ms | 7398.8ms |
| string/replace | 353.9ms | 7207.5ms | 507.8ms | 2138.1ms | 471.1ms | 4359.9ms |
| string/case-convert | 314.6ms | 10732.2ms | 348.5ms | 2107.8ms | 314.3ms | 10774.2ms |
| string/substring | 133.1ms | 37.95ms | 135.8ms | 285.5ms | 140.1ms | 85.40ms |
| string/trim | 247.8ms | 4417.8ms | 317.2ms | 1850.8ms | 288.0ms | 2497.9ms |
| string/startsWith-endsWith | 274.6ms | 4181.7ms | 303.3ms | 1937.0ms | 281.5ms | 4602.0ms |
| array/push-pop | 42.31ms | 32.84ms | 31.01ms | 108.0ms | 30.16ms | 33.03ms |
| array/sort-i32 | 71.28ms | 30.90ms | 54.15ms | 164.3ms | 50.73ms | 36.56ms |
| array/map-filter | 60.24ms | 33.36ms | 53.13ms | 136.2ms | 47.01ms | 34.63ms |
| array/reduce | 37.41ms | 36.21ms | 34.70ms | 110.3ms | 35.18ms | 27.10ms |
| array/indexOf | 47.91ms | 26.00ms | 38.46ms | 113.4ms | 38.33ms | 29.02ms |
| array/slice | 38.68ms | 27.25ms | 40.91ms | 234.2ms | 44.85ms | 64.12ms |
| array/reverse | 35.88ms | 27.12ms | 39.10ms | 116.1ms | 33.96ms | 30.17ms |
| array/forEach | 44.53ms | 26.60ms | 37.78ms | 121.2ms | 42.62ms | 28.28ms |
| array/find | 51.55ms | 139.0ms | 63.70ms | 392.4ms | 60.74ms | 178.4ms |
| dom/create-elements | 607.5ms | 4629.5ms | 125.2ms | 23.00ms | — | — |
| dom/set-attributes | 368.4ms | 4436.0ms | 121.1ms | 21.53ms | — | — |
| dom/read-attributes | 121.2ms | 10544.8ms | 145.7ms | 23.39ms | — | — |
| dom/modify-text | 102.8ms | 6989.5ms | 114.0ms | 21.81ms | — | — |
| mixed/csv-parse | 609.8ms | 4297.9ms | 573.2ms | 2549.5ms | 491.7ms | 2467.3ms |
| mixed/text-search | 340.1ms | 7214.0ms | 385.6ms | 1891.1ms | 366.6ms | 7471.7ms |
| mixed/fibonacci | 102.6ms | 24.05ms | 93.78ms | 101.5ms | 94.13ms | 23.75ms |
| mixed/matrix-multiply | 97.10ms | 34.61ms | 78.63ms | 297.7ms | 74.18ms | 81.36ms |
| mixed/sieve | 83.62ms | 45.74ms | 81.72ms | 301.3ms | 91.14ms | 80.31ms |
