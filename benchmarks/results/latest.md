# js2wasm Benchmark Results

Date: 2026-12-26
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.030ms | 0.132ms | 0.036ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.004ms | gc-native |
| string/indexOf | 0.015ms | 0.007ms | 0.010ms | gc-native |
| string/includes | 0.015ms | 0.008ms | 0.010ms | gc-native |
| string/split | 0.332ms | 0.370ms | 0.345ms | js |
| string/replace | 0.074ms | 0.048ms | 0.056ms | gc-native |
| string/case-convert | 0.045ms | 0.064ms | 0.073ms | js |
| string/substring | 0.081ms | 0.047ms | 0.077ms | gc-native |
| string/trim | 0.134ms | 0.172ms | 0.185ms | js |
| string/startsWith-endsWith | 0.320ms | 0.202ms | 0.140ms | linear-memory |
| array/push-pop | 1.38ms | 0.480ms | 0.144ms | linear-memory |
| array/sort-i32 | 0.660ms | 0.598ms | 0.520ms | linear-memory |
| array/map-filter | 0.109ms | 0.721ms | 0.639ms | js |
| array/reduce | 1.95ms | 0.495ms | 0.158ms | linear-memory |
| array/indexOf | 3.47ms | 4.38ms | 4.25ms | js |
| array/slice | 0.032ms | 0.243ms | 0.295ms | js |
| array/reverse | 6.86ms | 2.91ms | 4.56ms | gc-native |
| array/forEach | 0.044ms | 0.017ms | 0.016ms | linear-memory |
| array/find | 0.213ms | 0.300ms | 0.248ms | js |
| dom/create-elements | 0.032ms | 3.26ms | 3.34ms | js |
| dom/set-attributes | 0.089ms | 7.76ms | 9.60ms | js |
| dom/read-attributes | 0.048ms | 4.30ms | 4.25ms | js |
| dom/modify-text | 0.024ms | 3.09ms | 2.92ms | js |
| mixed/csv-parse | 0.752ms | 0.580ms | 0.640ms | gc-native |
| mixed/text-search | 0.313ms | 1.30ms | 0.439ms | js |
| mixed/fibonacci | 0.097ms | 0.150ms | 0.150ms | js |
| mixed/matrix-multiply | 0.149ms | 0.056ms | 0.051ms | linear-memory |
| mixed/sieve | 1.45ms | 0.648ms | 0.418ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 2.96 | 13.24 | 3.58 |
| string/concat-long | 1000 | 3.24 | 3.24 | 4.10 |
| string/indexOf | 1000 | 14.81 | 7.30 | 10.22 |
| string/includes | 1000 | 14.60 | 7.55 | 10.19 |
| string/split | 10000 | 33.19 | 37.00 | 34.54 |
| string/replace | 1000 | 73.65 | 47.89 | 56.39 |
| string/case-convert | 2000 | 22.64 | 31.97 | 36.64 |
| string/substring | 10000 | 8.08 | 4.65 | 7.74 |
| string/trim | 10000 | 13.41 | 17.17 | 18.47 |
| string/startsWith-endsWith | 20000 | 16.01 | 10.11 | 7.01 |
| array/map-filter | 30000 | 3.62 | 24.05 | 21.31 |
| array/indexOf | 1000 | 3465.38 | 4384.05 | 4245.40 |
| dom/create-elements | 2000 | 16.04 | 1628.99 | 1670.50 |
| dom/set-attributes | 6000 | 14.84 | 1292.65 | 1599.62 |
| dom/read-attributes | 3000 | 15.96 | 1433.62 | 1416.84 |
| dom/modify-text | 2000 | 11.88 | 1547.33 | 1459.56 |
| mixed/csv-parse | 11000 | 68.33 | 52.75 | 58.19 |
| mixed/text-search | 40000 | 7.83 | 32.56 | 10.98 |
| mixed/fibonacci | 10000 | 9.73 | 14.99 | 14.99 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.45 | 0.40 |
| mixed/sieve | 200000 | 7.26 | 3.24 | 2.09 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 4.48x slower | 1.21x slower |
| string/concat-long | 1.00x faster | 1.27x slower |
| string/indexOf | 2.03x faster | 1.45x faster |
| string/includes | 1.93x faster | 1.43x faster |
| string/split | 1.11x slower | 1.04x slower |
| string/replace | 1.54x faster | 1.31x faster |
| string/case-convert | 1.41x slower | 1.62x slower |
| string/substring | 1.74x faster | 1.04x faster |
| string/trim | 1.28x slower | 1.38x slower |
| string/startsWith-endsWith | 1.58x faster | 2.28x faster |
| array/push-pop | 2.88x faster | 9.61x faster |
| array/sort-i32 | 1.10x faster | 1.27x faster |
| array/map-filter | 6.64x slower | 5.88x slower |
| array/reduce | 3.93x faster | 12.31x faster |
| array/indexOf | 1.27x slower | 1.23x slower |
| array/slice | 7.68x slower | 9.33x slower |
| array/reverse | 2.36x faster | 1.50x faster |
| array/forEach | 2.60x faster | 2.76x faster |
| array/find | 1.41x slower | 1.17x slower |
| dom/create-elements | 101.56x slower | 104.15x slower |
| dom/set-attributes | 87.10x slower | 107.78x slower |
| dom/read-attributes | 89.84x slower | 88.79x slower |
| dom/modify-text | 130.26x slower | 122.87x slower |
| mixed/csv-parse | 1.30x faster | 1.17x faster |
| mixed/text-search | 4.16x slower | 1.40x slower |
| mixed/fibonacci | 1.54x slower | 1.54x slower |
| mixed/matrix-multiply | 2.66x faster | 2.95x faster |
| mixed/sieve | 2.24x faster | 3.47x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.7KB | 4.7KB |
| string/concat-long | 1.4KB | 12.9KB |
| string/indexOf | 573B | 12.5KB |
| string/includes | 578B | 12.5KB |
| string/split | 50.1KB | 72.6KB |
| string/replace | 49.9KB | 72.3KB |
| string/case-convert | 51.3KB | 74.0KB |
| string/substring | 408B | 12.2KB |
| string/trim | 39.7KB | 57.3KB |
| string/startsWith-endsWith | 41.0KB | 58.7KB |
| array/push-pop | 146B | 460B |
| array/sort-i32 | 35.8KB | 51.4KB |
| array/map-filter | 49.3KB | 71.2KB |
| array/reduce | 139B | 453B |
| array/indexOf | 205B | 510B |
| array/slice | 44.8KB | 66.5KB |
| array/reverse | 35.4KB | 50.9KB |
| array/forEach | 139B | 453B |
| array/find | 4.5KB | 7.5KB |
| dom/create-elements | 199.3KB | 262.1KB |
| dom/set-attributes | 200.5KB | 263.6KB |
| dom/read-attributes | 205.0KB | 268.7KB |
| dom/modify-text | 202.5KB | 265.8KB |
| mixed/csv-parse | 62.7KB | 88.4KB |
| mixed/text-search | 50.9KB | 74.3KB |
| mixed/fibonacci | 383B | 418B |
| mixed/matrix-multiply | 933B | 2.9KB |
| mixed/sieve | 418B | 2.5KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 308.5ms | 82.85ms | 102.4ms | 57.24ms |
| string/concat-long | 184.0ms | 43.93ms | 151.3ms | 67.42ms |
| string/indexOf | 123.4ms | 32.19ms | 130.4ms | 71.66ms |
| string/includes | 110.1ms | 38.74ms | 111.2ms | 62.06ms |
| string/split | 453.6ms | 3334.2ms | 442.7ms | 3630.8ms |
| string/replace | 310.0ms | 1511.0ms | 353.8ms | 4072.9ms |
| string/case-convert | 207.8ms | 3555.2ms | 236.7ms | 8930.1ms |
| string/substring | 88.74ms | 29.60ms | 102.1ms | 54.68ms |
| string/trim | 168.7ms | 3692.6ms | 201.0ms | 1603.5ms |
| string/startsWith-endsWith | 174.3ms | 3702.8ms | 219.4ms | 9246.4ms |
| array/push-pop | 40.72ms | 23.86ms | 31.31ms | 22.69ms |
| array/sort-i32 | 300.3ms | 3825.4ms | 298.1ms | 3871.7ms |
| array/map-filter | 393.4ms | 9399.5ms | 375.8ms | 9243.1ms |
| array/reduce | 37.02ms | 22.53ms | 33.27ms | 20.12ms |
| array/indexOf | 38.57ms | 17.64ms | 37.03ms | 20.67ms |
| array/slice | 284.3ms | 3843.9ms | 311.1ms | 9089.0ms |
| array/reverse | 193.3ms | 9325.1ms | 223.4ms | 3718.6ms |
| array/forEach | 45.71ms | 17.70ms | 43.00ms | 20.50ms |
| array/find | 55.12ms | 99.06ms | 58.06ms | 134.7ms |
| dom/create-elements | 3056.9ms | 10580.7ms | 2318.1ms | 9811.8ms |
| dom/set-attributes | 2386.7ms | 9137.2ms | 2534.8ms | 4438.6ms |
| dom/read-attributes | 2322.1ms | 4130.8ms | 2176.4ms | 9585.2ms |
| dom/modify-text | 2201.8ms | 4266.1ms | 2049.4ms | 4438.5ms |
| mixed/csv-parse | 434.8ms | 14356.2ms | 464.7ms | 4002.9ms |
| mixed/text-search | 278.5ms | 9044.1ms | 414.9ms | 9455.8ms |
| mixed/fibonacci | 87.33ms | 21.98ms | 60.90ms | 20.65ms |
| mixed/matrix-multiply | 77.08ms | 25.13ms | 74.82ms | 48.89ms |
| mixed/sieve | 76.49ms | 38.77ms | 78.19ms | 51.21ms |
