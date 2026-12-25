# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.021ms | 0.021ms | 0.029ms | gc-native |
| string/concat-long | 0.002ms | 0.002ms | 0.003ms | gc-native |
| string/indexOf | 0.010ms | 0.010ms | 0.012ms | gc-native |
| string/includes | 0.010ms | 0.010ms | 0.012ms | gc-native |
| string/split | 0.235ms | 0.301ms | 0.266ms | js |
| string/replace | 0.053ms | 0.049ms | 0.047ms | linear-memory |
| string/case-convert | 0.032ms | 0.057ms | 0.064ms | js |
| string/substring | 0.050ms | 0.112ms | 0.127ms | js |
| string/trim | 0.089ms | 0.182ms | 0.206ms | js |
| string/startsWith-endsWith | 0.206ms | 0.194ms | 0.164ms | linear-memory |
| array/push-pop | 1.09ms | 0.392ms | 0.112ms | linear-memory |
| array/sort-i32 | 0.403ms | 0.485ms | 0.438ms | js |
| array/map-filter | 0.082ms | 0.045ms | 0.035ms | linear-memory |
| array/reduce | 1.48ms | 0.378ms | 0.092ms | linear-memory |
| array/indexOf | 2.51ms | 3.09ms | 2.79ms | js |
| array/slice | 0.019ms | 0.018ms | 0.005ms | linear-memory |
| array/reverse | 4.52ms | 1.84ms | 2.68ms | gc-native |
| array/forEach | 0.034ms | 0.010ms | 0.009ms | linear-memory |
| array/find | 0.158ms | 0.184ms | 0.169ms | js |
| dom/create-elements | 0.024ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.064ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.036ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.017ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.266ms | 0.389ms | 0.422ms | js |
| mixed/text-search | 0.193ms | 0.345ms | 0.375ms | js |
| mixed/fibonacci | 0.062ms | 0.148ms | 0.148ms | js |
| mixed/matrix-multiply | 0.103ms | 0.039ms | 0.038ms | linear-memory |
| mixed/sieve | 1.11ms | 0.510ms | 0.253ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 2.13 | 2.08 | 2.85 |
| string/concat-long | 1000 | 2.40 | 1.99 | 2.90 |
| string/indexOf | 1000 | 10.28 | 9.84 | 11.90 |
| string/includes | 1000 | 10.45 | 10.16 | 12.16 |
| string/split | 10000 | 23.49 | 30.11 | 26.63 |
| string/replace | 1000 | 52.57 | 48.87 | 46.72 |
| string/case-convert | 2000 | 16.04 | 28.33 | 31.77 |
| string/substring | 10000 | 4.97 | 11.16 | 12.71 |
| string/trim | 10000 | 8.95 | 18.20 | 20.57 |
| string/startsWith-endsWith | 20000 | 10.29 | 9.70 | 8.21 |
| array/map-filter | 30000 | 2.73 | 1.49 | 1.18 |
| array/indexOf | 1000 | 2512.43 | 3089.47 | 2789.74 |
| dom/create-elements | 2000 | 12.13 | — | — |
| dom/set-attributes | 6000 | 10.61 | — | — |
| dom/read-attributes | 3000 | 12.10 | — | — |
| dom/modify-text | 2000 | 8.30 | — | — |
| mixed/csv-parse | 11000 | 24.18 | 35.37 | 38.37 |
| mixed/text-search | 40000 | 4.83 | 8.63 | 9.39 |
| mixed/fibonacci | 10000 | 6.16 | 14.77 | 14.79 |
| mixed/matrix-multiply | 125000 | 0.82 | 0.31 | 0.30 |
| mixed/sieve | 200000 | 5.54 | 2.55 | 1.26 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.02x faster | 1.34x slower |
| string/concat-long | 1.21x faster | 1.21x slower |
| string/indexOf | 1.04x faster | 1.16x slower |
| string/includes | 1.03x faster | 1.16x slower |
| string/split | 1.28x slower | 1.13x slower |
| string/replace | 1.08x faster | 1.13x faster |
| string/case-convert | 1.77x slower | 1.98x slower |
| string/substring | 2.24x slower | 2.56x slower |
| string/trim | 2.03x slower | 2.30x slower |
| string/startsWith-endsWith | 1.06x faster | 1.25x faster |
| array/push-pop | 2.78x faster | 9.77x faster |
| array/sort-i32 | 1.20x slower | 1.09x slower |
| array/map-filter | 1.83x faster | 2.31x faster |
| array/reduce | 3.91x faster | 16.08x faster |
| array/indexOf | 1.23x slower | 1.11x slower |
| array/slice | 1.06x faster | 3.64x faster |
| array/reverse | 2.45x faster | 1.69x faster |
| array/forEach | 3.40x faster | 3.73x faster |
| array/find | 1.17x slower | 1.07x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 1.46x slower | 1.59x slower |
| mixed/text-search | 1.79x slower | 1.94x slower |
| mixed/fibonacci | 2.40x slower | 2.40x slower |
| mixed/matrix-multiply | 2.62x faster | 2.71x faster |
| mixed/sieve | 2.17x faster | 4.39x faster |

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
| string/concat-short | 472.9ms | 1527.7ms | 261.8ms | 1530.1ms |
| string/concat-long | 112.7ms | 422.9ms | 128.1ms | 542.0ms |
| string/indexOf | 105.1ms | 460.6ms | 112.5ms | 543.3ms |
| string/includes | 96.31ms | 431.3ms | 112.3ms | 546.4ms |
| string/split | 348.8ms | 1768.1ms | 322.9ms | 1893.1ms |
| string/replace | 332.0ms | 1687.9ms | 313.0ms | 1794.3ms |
| string/case-convert | 209.2ms | 1696.1ms | 231.0ms | 1867.7ms |
| string/substring | 93.74ms | 422.0ms | 92.41ms | 509.5ms |
| string/trim | 181.3ms | 1665.6ms | 187.9ms | 1745.6ms |
| string/startsWith-endsWith | 184.2ms | 1656.8ms | 207.4ms | 1836.3ms |
| array/push-pop | 33.94ms | 283.3ms | 27.54ms | 391.4ms |
| array/sort-i32 | 67.70ms | 388.9ms | 44.56ms | 420.6ms |
| array/map-filter | 46.66ms | 391.9ms | 42.38ms | 437.4ms |
| array/reduce | 38.07ms | 290.0ms | 36.63ms | 371.8ms |
| array/indexOf | 42.21ms | 290.5ms | 38.39ms | 403.9ms |
| array/slice | 45.31ms | 306.4ms | 39.67ms | 429.6ms |
| array/reverse | 32.60ms | 299.5ms | 33.24ms | 399.4ms |
| array/forEach | 35.61ms | 265.6ms | 37.41ms | 372.5ms |
| array/find | 245.8ms | 1464.3ms | 252.1ms | 1613.5ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 397.6ms | 1788.2ms | 366.7ms | 1993.2ms |
| mixed/text-search | 333.8ms | 1668.6ms | 361.2ms | 1803.8ms |
| mixed/fibonacci | 32.51ms | 342.8ms | 28.05ms | 337.5ms |
| mixed/matrix-multiply | 68.00ms | 376.9ms | 57.62ms | 448.0ms |
| mixed/sieve | 64.30ms | 380.9ms | 64.82ms | 454.1ms |
