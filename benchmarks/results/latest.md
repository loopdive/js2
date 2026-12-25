# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.032ms | 0.036ms | 0.119ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.009ms | js |
| string/indexOf | 0.012ms | 0.013ms | 0.029ms | js |
| string/includes | 0.012ms | 0.013ms | 0.024ms | js |
| string/split | 0.275ms | 1.25ms | 1.59ms | js |
| string/replace | 0.065ms | 0.081ms | 0.116ms | js |
| string/case-convert | 0.041ms | 0.070ms | 0.077ms | js |
| string/substring | 0.079ms | 0.148ms | 0.529ms | js |
| string/trim | 0.115ms | 0.223ms | 0.254ms | js |
| string/startsWith-endsWith | 0.390ms | 0.222ms | 0.176ms | linear-memory |
| array/push-pop | 1.14ms | 0.387ms | 0.374ms | linear-memory |
| array/sort-i32 | 0.497ms | 0.559ms | 0.570ms | js |
| array/map-filter | 0.107ms | 0.071ms | 0.063ms | linear-memory |
| array/reduce | 1.70ms | 0.376ms | 0.251ms | linear-memory |
| array/indexOf | 4.21ms | 4.86ms | 4.62ms | js |
| array/slice | 0.028ms | 0.040ms | 0.010ms | linear-memory |
| array/reverse | 5.33ms | 2.95ms | 3.97ms | gc-native |
| array/forEach | 0.046ms | 0.017ms | 0.025ms | gc-native |
| array/find | 0.227ms | 0.361ms | 0.300ms | js |
| dom/create-elements | 0.049ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.102ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.058ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.047ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.325ms | 1.01ms | 1.39ms | js |
| mixed/text-search | 0.330ms | 0.598ms | 0.462ms | js |
| mixed/fibonacci | 0.107ms | 0.155ms | 0.154ms | js |
| mixed/matrix-multiply | 0.148ms | 0.070ms | 0.225ms | gc-native |
| mixed/sieve | 1.31ms | 0.630ms | 0.432ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 3.25 | 3.58 | 11.91 |
| string/concat-long | 1000 | 2.89 | 3.50 | 9.15 |
| string/indexOf | 1000 | 12.25 | 12.58 | 29.03 |
| string/includes | 1000 | 12.27 | 12.98 | 23.94 |
| string/split | 10000 | 27.52 | 125.00 | 158.70 |
| string/replace | 1000 | 65.39 | 81.43 | 115.59 |
| string/case-convert | 2000 | 20.74 | 35.00 | 38.30 |
| string/substring | 10000 | 7.88 | 14.76 | 52.87 |
| string/trim | 10000 | 11.51 | 22.32 | 25.39 |
| string/startsWith-endsWith | 20000 | 19.49 | 11.12 | 8.80 |
| array/map-filter | 30000 | 3.56 | 2.36 | 2.10 |
| array/indexOf | 1000 | 4210.10 | 4860.16 | 4615.30 |
| dom/create-elements | 2000 | 24.34 | — | — |
| dom/set-attributes | 6000 | 16.99 | — | — |
| dom/read-attributes | 3000 | 19.19 | — | — |
| dom/modify-text | 2000 | 23.55 | — | — |
| mixed/csv-parse | 11000 | 29.50 | 91.43 | 125.92 |
| mixed/text-search | 40000 | 8.24 | 14.96 | 11.54 |
| mixed/fibonacci | 10000 | 10.65 | 15.46 | 15.37 |
| mixed/matrix-multiply | 125000 | 1.18 | 0.56 | 1.80 |
| mixed/sieve | 200000 | 6.54 | 3.15 | 2.16 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.10x slower | 3.67x slower |
| string/concat-long | 1.21x slower | 3.16x slower |
| string/indexOf | 1.03x slower | 2.37x slower |
| string/includes | 1.06x slower | 1.95x slower |
| string/split | 4.54x slower | 5.77x slower |
| string/replace | 1.25x slower | 1.77x slower |
| string/case-convert | 1.69x slower | 1.85x slower |
| string/substring | 1.87x slower | 6.71x slower |
| string/trim | 1.94x slower | 2.21x slower |
| string/startsWith-endsWith | 1.75x faster | 2.21x faster |
| array/push-pop | 2.95x faster | 3.05x faster |
| array/sort-i32 | 1.12x slower | 1.15x slower |
| array/map-filter | 1.51x faster | 1.69x faster |
| array/reduce | 4.52x faster | 6.77x faster |
| array/indexOf | 1.15x slower | 1.10x slower |
| array/slice | 1.44x slower | 2.72x faster |
| array/reverse | 1.81x faster | 1.34x faster |
| array/forEach | 2.68x faster | 1.85x faster |
| array/find | 1.59x slower | 1.32x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 3.10x slower | 4.27x slower |
| mixed/text-search | 1.82x slower | 1.40x slower |
| mixed/fibonacci | 1.45x slower | 1.44x slower |
| mixed/matrix-multiply | 2.11x faster | 1.52x slower |
| mixed/sieve | 2.08x faster | 3.03x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 28.2KB | 41.1KB |
| string/concat-long | 747B | 10.8KB |
| string/indexOf | 453B | 11.5KB |
| string/includes | 461B | 11.5KB |
| string/split | 46.7KB | 68.7KB |
| string/replace | 47.2KB | 69.5KB |
| string/case-convert | 51.6KB | 77.5KB |
| string/substring | 836B | 10.2KB |
| string/trim | 40.1KB | 60.9KB |
| string/startsWith-endsWith | 41.4KB | 62.4KB |
| array/push-pop | 185B | 20.8KB |
| array/sort-i32 | 654B | 21.3KB |
| array/map-filter | 637B | 21.3KB |
| array/reduce | 172B | 20.7KB |
| array/indexOf | 253B | 22.2KB |
| array/slice | 231B | 22.6KB |
| array/reverse | 229B | 20.9KB |
| array/forEach | 172B | 20.7KB |
| array/find | 34.6KB | 49.9KB |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 58.9KB | 84.5KB |
| mixed/text-search | 48.4KB | 71.5KB |
| mixed/fibonacci | 411B | 1.2KB |
| mixed/matrix-multiply | 963B | 22.2KB |
| mixed/sieve | 451B | 21.8KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 577.8ms | 1794.3ms | 296.6ms | 1794.6ms |
| string/concat-long | 181.9ms | 498.2ms | 175.9ms | 592.8ms |
| string/indexOf | 155.2ms | 476.8ms | 183.4ms | 619.4ms |
| string/includes | 153.4ms | 490.7ms | 158.9ms | 625.0ms |
| string/split | 401.6ms | 1969.6ms | 367.4ms | 2114.9ms |
| string/replace | 318.2ms | 1948.9ms | 383.3ms | 2137.5ms |
| string/case-convert | 315.4ms | 2030.0ms | 391.3ms | 2218.2ms |
| string/substring | 140.9ms | 474.8ms | 151.1ms | 591.5ms |
| string/trim | 303.1ms | 1939.8ms | 319.6ms | 2173.4ms |
| string/startsWith-endsWith | 283.8ms | 1893.9ms | 301.7ms | 2133.2ms |
| array/push-pop | 213.7ms | 382.5ms | 265.6ms | 523.6ms |
| array/sort-i32 | 261.5ms | 461.6ms | 243.9ms | 582.4ms |
| array/map-filter | 244.8ms | 500.6ms | 242.0ms | 546.8ms |
| array/reduce | 216.0ms | 391.6ms | 269.5ms | 516.1ms |
| array/indexOf | 238.7ms | 387.5ms | 264.1ms | 535.8ms |
| array/slice | 235.1ms | 396.7ms | 236.6ms | 549.0ms |
| array/reverse | 199.2ms | 406.6ms | 259.5ms | 535.3ms |
| array/forEach | 232.2ms | 365.3ms | 234.6ms | 510.7ms |
| array/find | 239.6ms | 1707.2ms | 246.7ms | 1837.4ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 379.5ms | 2139.4ms | 458.3ms | 2268.6ms |
| mixed/text-search | 310.4ms | 1989.3ms | 389.4ms | 2145.0ms |
| mixed/fibonacci | 66.50ms | 414.0ms | 62.59ms | 469.9ms |
| mixed/matrix-multiply | 265.2ms | 498.3ms | 256.3ms | 610.1ms |
| mixed/sieve | 300.3ms | 489.1ms | 288.7ms | 599.3ms |
