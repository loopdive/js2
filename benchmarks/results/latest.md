# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.019ms | 0.022ms | 0.030ms | js |
| string/concat-long | 0.002ms | 0.002ms | 0.003ms | gc-native |
| string/indexOf | 0.011ms | 0.010ms | 0.012ms | gc-native |
| string/includes | 0.010ms | 0.010ms | 0.012ms | js |
| string/split | 0.211ms | 0.276ms | 0.266ms | js |
| string/replace | 0.048ms | 0.051ms | 0.046ms | linear-memory |
| string/case-convert | 0.033ms | 0.056ms | 0.063ms | js |
| string/substring | 0.050ms | 0.111ms | 0.127ms | js |
| string/trim | 0.089ms | 0.181ms | 0.204ms | js |
| string/startsWith-endsWith | 0.205ms | 0.194ms | 0.162ms | linear-memory |
| array/push-pop | 1.09ms | 0.393ms | 0.111ms | linear-memory |
| array/sort-i32 | 0.411ms | 0.467ms | 0.436ms | js |
| array/map-filter | 0.081ms | 0.044ms | 0.035ms | linear-memory |
| array/reduce | 1.42ms | 0.360ms | 0.093ms | linear-memory |
| array/indexOf | 2.49ms | 3.07ms | 2.77ms | js |
| array/slice | 0.018ms | 0.017ms | 0.005ms | linear-memory |
| array/reverse | 4.47ms | 1.83ms | 2.61ms | gc-native |
| array/forEach | 0.034ms | 0.010ms | 0.009ms | linear-memory |
| array/find | 0.155ms | 0.188ms | 0.168ms | js |
| dom/create-elements | 0.023ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.062ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.034ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.016ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.527ms | 0.402ms | 0.418ms | gc-native |
| mixed/text-search | 0.192ms | 0.350ms | 0.375ms | js |
| mixed/fibonacci | 0.059ms | 0.147ms | 0.147ms | js |
| mixed/matrix-multiply | 0.102ms | 0.041ms | 0.038ms | linear-memory |
| mixed/sieve | 1.09ms | 0.503ms | 0.284ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 1.88 | 2.15 | 2.99 |
| string/concat-long | 1000 | 2.36 | 1.92 | 2.90 |
| string/indexOf | 1000 | 10.54 | 10.13 | 12.27 |
| string/includes | 1000 | 10.14 | 10.45 | 12.07 |
| string/split | 10000 | 21.07 | 27.57 | 26.60 |
| string/replace | 1000 | 48.42 | 51.47 | 46.49 |
| string/case-convert | 2000 | 16.59 | 27.88 | 31.30 |
| string/substring | 10000 | 4.96 | 11.09 | 12.72 |
| string/trim | 10000 | 8.90 | 18.07 | 20.44 |
| string/startsWith-endsWith | 20000 | 10.23 | 9.71 | 8.11 |
| array/map-filter | 30000 | 2.69 | 1.46 | 1.18 |
| array/indexOf | 1000 | 2493.03 | 3071.24 | 2765.20 |
| dom/create-elements | 2000 | 11.54 | — | — |
| dom/set-attributes | 6000 | 10.27 | — | — |
| dom/read-attributes | 3000 | 11.42 | — | — |
| dom/modify-text | 2000 | 8.19 | — | — |
| mixed/csv-parse | 11000 | 47.89 | 36.53 | 38.01 |
| mixed/text-search | 40000 | 4.79 | 8.76 | 9.38 |
| mixed/fibonacci | 10000 | 5.87 | 14.68 | 14.71 |
| mixed/matrix-multiply | 125000 | 0.81 | 0.32 | 0.30 |
| mixed/sieve | 200000 | 5.43 | 2.51 | 1.42 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.14x slower | 1.59x slower |
| string/concat-long | 1.23x faster | 1.23x slower |
| string/indexOf | 1.04x faster | 1.16x slower |
| string/includes | 1.03x slower | 1.19x slower |
| string/split | 1.31x slower | 1.26x slower |
| string/replace | 1.06x slower | 1.04x faster |
| string/case-convert | 1.68x slower | 1.89x slower |
| string/substring | 2.23x slower | 2.56x slower |
| string/trim | 2.03x slower | 2.30x slower |
| string/startsWith-endsWith | 1.05x faster | 1.26x faster |
| array/push-pop | 2.77x faster | 9.75x faster |
| array/sort-i32 | 1.14x slower | 1.06x slower |
| array/map-filter | 1.84x faster | 2.28x faster |
| array/reduce | 3.95x faster | 15.29x faster |
| array/indexOf | 1.23x slower | 1.11x slower |
| array/slice | 1.07x faster | 3.50x faster |
| array/reverse | 2.44x faster | 1.71x faster |
| array/forEach | 3.33x faster | 3.73x faster |
| array/find | 1.21x slower | 1.08x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 1.31x faster | 1.26x faster |
| mixed/text-search | 1.83x slower | 1.96x slower |
| mixed/fibonacci | 2.50x slower | 2.50x slower |
| mixed/matrix-multiply | 2.51x faster | 2.69x faster |
| mixed/sieve | 2.16x faster | 3.82x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 28.3KB | 41.2KB |
| string/concat-long | 752B | 10.8KB |
| string/indexOf | 582B | 11.5KB |
| string/includes | 590B | 11.5KB |
| string/split | 47.3KB | 69.3KB |
| string/replace | 47.1KB | 69.1KB |
| string/case-convert | 49.1KB | 70.6KB |
| string/substring | 851B | 10.3KB |
| string/trim | 37.6KB | 54.0KB |
| string/startsWith-endsWith | 38.9KB | 55.5KB |
| array/push-pop | 152B | 615B |
| array/sort-i32 | 626B | 1.2KB |
| array/map-filter | 609B | 1.2KB |
| array/reduce | 139B | 593B |
| array/indexOf | 220B | 669B |
| array/slice | 198B | 1.1KB |
| array/reverse | 196B | 743B |
| array/forEach | 139B | 593B |
| array/find | 34.6KB | 50.0KB |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 59.5KB | 85.1KB |
| mixed/text-search | 48.2KB | 71.1KB |
| mixed/fibonacci | 416B | 465B |
| mixed/matrix-multiply | 939B | 2.1KB |
| mixed/sieve | 418B | 1.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 453.2ms | 1433.7ms | 201.1ms | 1478.7ms |
| string/concat-long | 91.81ms | 401.8ms | 95.01ms | 489.6ms |
| string/indexOf | 86.08ms | 478.0ms | 90.42ms | 522.4ms |
| string/includes | 75.74ms | 400.5ms | 78.31ms | 492.8ms |
| string/split | 284.6ms | 1674.7ms | 266.0ms | 1829.0ms |
| string/replace | 228.9ms | 1701.0ms | 218.9ms | 1770.3ms |
| string/case-convert | 160.0ms | 1675.0ms | 165.8ms | 1831.6ms |
| string/substring | 92.48ms | 406.0ms | 89.72ms | 500.6ms |
| string/trim | 156.3ms | 1619.4ms | 163.3ms | 1751.7ms |
| string/startsWith-endsWith | 151.5ms | 1603.5ms | 157.5ms | 1731.1ms |
| array/push-pop | 30.95ms | 301.6ms | 24.29ms | 373.5ms |
| array/sort-i32 | 47.21ms | 378.7ms | 35.32ms | 441.1ms |
| array/map-filter | 40.18ms | 388.9ms | 38.73ms | 437.6ms |
| array/reduce | 30.92ms | 278.2ms | 32.87ms | 395.6ms |
| array/indexOf | 38.77ms | 285.7ms | 30.88ms | 394.4ms |
| array/slice | 36.68ms | 311.3ms | 36.11ms | 400.4ms |
| array/reverse | 56.36ms | 302.4ms | 28.78ms | 387.5ms |
| array/forEach | 32.40ms | 270.1ms | 28.68ms | 347.1ms |
| array/find | 193.7ms | 1371.5ms | 182.5ms | 1482.1ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 342.6ms | 1823.1ms | 321.8ms | 1905.7ms |
| mixed/text-search | 250.8ms | 1683.8ms | 243.0ms | 1766.8ms |
| mixed/fibonacci | 27.70ms | 323.1ms | 31.01ms | 325.8ms |
| mixed/matrix-multiply | 68.06ms | 362.6ms | 53.74ms | 436.9ms |
| mixed/sieve | 61.78ms | 350.2ms | 59.62ms | 431.2ms |
