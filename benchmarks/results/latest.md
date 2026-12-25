# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.042ms | 0.172ms | 0.043ms | js |
| string/concat-long | 0.004ms | 0.004ms | 0.005ms | js |
| string/indexOf | 0.019ms | 0.015ms | 0.019ms | gc-native |
| string/includes | 0.019ms | 0.016ms | 0.019ms | gc-native |
| string/split | 0.415ms | 0.524ms | 0.472ms | js |
| string/replace | 0.113ms | 0.073ms | 0.076ms | gc-native |
| string/case-convert | 0.059ms | 0.088ms | 0.098ms | js |
| string/substring | 0.098ms | 0.170ms | 0.205ms | js |
| string/trim | 0.170ms | 0.274ms | 0.290ms | js |
| string/startsWith-endsWith | 0.402ms | 0.316ms | 0.239ms | linear-memory |
| array/push-pop | 1.54ms | 0.544ms | 0.190ms | linear-memory |
| array/sort-i32 | 0.794ms | 0.714ms | 0.651ms | linear-memory |
| array/map-filter | 0.131ms | 0.073ms | 0.058ms | linear-memory |
| array/reduce | 2.27ms | 0.534ms | 0.189ms | linear-memory |
| array/indexOf | 3.95ms | 5.10ms | 5.10ms | js |
| array/slice | 0.025ms | 0.030ms | 0.011ms | linear-memory |
| array/reverse | 7.81ms | 3.34ms | 6.24ms | gc-native |
| array/forEach | 0.049ms | 0.021ms | 0.018ms | linear-memory |
| array/find | 0.254ms | 0.345ms | 0.284ms | js |
| dom/create-elements | 0.038ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.106ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.058ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.030ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.501ms | 1.11ms | 0.768ms | js |
| mixed/text-search | 0.389ms | 0.593ms | 0.642ms | js |
| mixed/fibonacci | 0.122ms | 0.261ms | 0.261ms | js |
| mixed/matrix-multiply | 0.160ms | 0.068ms | 0.058ms | linear-memory |
| mixed/sieve | 1.75ms | 0.779ms | 0.558ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 4.24 | 17.19 | 4.26 |
| string/concat-long | 1000 | 3.56 | 3.65 | 5.34 |
| string/indexOf | 1000 | 19.25 | 15.23 | 19.00 |
| string/includes | 1000 | 19.25 | 15.90 | 19.20 |
| string/split | 10000 | 41.52 | 52.43 | 47.17 |
| string/replace | 1000 | 113.05 | 72.90 | 75.76 |
| string/case-convert | 2000 | 29.57 | 43.85 | 48.98 |
| string/substring | 10000 | 9.85 | 16.97 | 20.53 |
| string/trim | 10000 | 17.01 | 27.43 | 29.04 |
| string/startsWith-endsWith | 20000 | 20.08 | 15.78 | 11.93 |
| array/map-filter | 30000 | 4.35 | 2.43 | 1.92 |
| array/indexOf | 1000 | 3951.73 | 5100.94 | 5097.97 |
| dom/create-elements | 2000 | 18.88 | — | — |
| dom/set-attributes | 6000 | 17.62 | — | — |
| dom/read-attributes | 3000 | 19.44 | — | — |
| dom/modify-text | 2000 | 14.97 | — | — |
| mixed/csv-parse | 11000 | 45.52 | 101.09 | 69.81 |
| mixed/text-search | 40000 | 9.73 | 14.81 | 16.06 |
| mixed/fibonacci | 10000 | 12.17 | 26.15 | 26.14 |
| mixed/matrix-multiply | 125000 | 1.28 | 0.54 | 0.47 |
| mixed/sieve | 200000 | 8.75 | 3.89 | 2.79 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 4.05x slower | 1.01x slower |
| string/concat-long | 1.03x slower | 1.50x slower |
| string/indexOf | 1.26x faster | 1.01x faster |
| string/includes | 1.21x faster | 1.00x faster |
| string/split | 1.26x slower | 1.14x slower |
| string/replace | 1.55x faster | 1.49x faster |
| string/case-convert | 1.48x slower | 1.66x slower |
| string/substring | 1.72x slower | 2.08x slower |
| string/trim | 1.61x slower | 1.71x slower |
| string/startsWith-endsWith | 1.27x faster | 1.68x faster |
| array/push-pop | 2.83x faster | 8.09x faster |
| array/sort-i32 | 1.11x faster | 1.22x faster |
| array/map-filter | 1.79x faster | 2.26x faster |
| array/reduce | 4.25x faster | 11.97x faster |
| array/indexOf | 1.29x slower | 1.29x slower |
| array/slice | 1.21x slower | 2.31x faster |
| array/reverse | 2.34x faster | 1.25x faster |
| array/forEach | 2.35x faster | 2.72x faster |
| array/find | 1.35x slower | 1.11x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 2.22x slower | 1.53x slower |
| mixed/text-search | 1.52x slower | 1.65x slower |
| mixed/fibonacci | 2.15x slower | 2.15x slower |
| mixed/matrix-multiply | 2.36x faster | 2.75x faster |
| mixed/sieve | 2.25x faster | 3.13x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.2KB | 3.6KB |
| string/concat-long | 1022B | 11.2KB |
| string/indexOf | 582B | 11.6KB |
| string/includes | 590B | 11.6KB |
| string/split | 48.4KB | 70.2KB |
| string/replace | 48.2KB | 70.1KB |
| string/case-convert | 50.2KB | 71.7KB |
| string/substring | 1.0KB | 10.4KB |
| string/trim | 38.7KB | 55.1KB |
| string/startsWith-endsWith | 40.0KB | 56.6KB |
| array/push-pop | 152B | 628B |
| array/sort-i32 | 626B | 1.2KB |
| array/map-filter | 609B | 1.2KB |
| array/reduce | 139B | 606B |
| array/indexOf | 220B | 678B |
| array/slice | 198B | 1.1KB |
| array/reverse | 196B | 756B |
| array/forEach | 139B | 606B |
| array/find | 4.5KB | 8.2KB |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 60.6KB | 85.7KB |
| mixed/text-search | 49.3KB | 72.0KB |
| mixed/fibonacci | 416B | 451B |
| mixed/matrix-multiply | 939B | 2.1KB |
| mixed/sieve | 418B | 1.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 416.1ms | 63.24ms | 121.4ms | 89.74ms |
| string/concat-long | 245.9ms | 40.09ms | 192.9ms | 74.20ms |
| string/indexOf | 157.8ms | 55.29ms | 170.8ms | 80.87ms |
| string/includes | 131.6ms | 47.21ms | 150.4ms | 75.70ms |
| string/split | 541.1ms | 7400.2ms | 525.1ms | 10547.8ms |
| string/replace | 450.4ms | 4273.1ms | 448.3ms | 7199.5ms |
| string/case-convert | 348.2ms | 4397.9ms | 320.2ms | 4471.2ms |
| string/substring | 133.4ms | 36.17ms | 145.1ms | 74.12ms |
| string/trim | 246.6ms | 4133.9ms | 290.6ms | 4444.1ms |
| string/startsWith-endsWith | 313.0ms | 7000.0ms | 331.9ms | 4661.0ms |
| array/push-pop | 50.80ms | 29.95ms | 41.94ms | 30.99ms |
| array/sort-i32 | 87.82ms | 26.65ms | 67.16ms | 42.20ms |
| array/map-filter | 62.35ms | 28.94ms | 56.37ms | 44.08ms |
| array/reduce | 51.23ms | 27.43ms | 47.03ms | 34.45ms |
| array/indexOf | 46.10ms | 22.12ms | 46.96ms | 30.96ms |
| array/slice | 56.83ms | 22.44ms | 58.58ms | 39.58ms |
| array/reverse | 43.44ms | 23.66ms | 42.07ms | 32.62ms |
| array/forEach | 46.87ms | 22.42ms | 45.21ms | 30.97ms |
| array/find | 85.62ms | 139.4ms | 77.34ms | 177.4ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 567.0ms | 7021.3ms | 624.2ms | 4529.5ms |
| mixed/text-search | 507.1ms | 4599.4ms | 449.0ms | 4464.2ms |
| mixed/fibonacci | 57.59ms | 28.49ms | 42.11ms | 25.76ms |
| mixed/matrix-multiply | 105.5ms | 28.18ms | 111.5ms | 58.31ms |
| mixed/sieve | 128.8ms | 36.35ms | 115.0ms | 44.68ms |
