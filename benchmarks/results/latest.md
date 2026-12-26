# js2wasm Benchmark Results

Date: 2026-12-26
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.021ms | 0.103ms | 0.022ms | js |
| string/concat-long | 0.002ms | 0.002ms | 0.002ms | gc-native |
| string/indexOf | 0.011ms | 0.011ms | 0.012ms | gc-native |
| string/includes | 0.011ms | 0.011ms | 0.012ms | js |
| string/split | 0.249ms | 0.315ms | 0.298ms | js |
| string/replace | 0.051ms | 0.043ms | 0.049ms | gc-native |
| string/case-convert | 0.035ms | 0.061ms | 0.068ms | js |
| string/substring | 0.054ms | 0.121ms | 0.139ms | js |
| string/trim | 0.097ms | 0.201ms | 0.220ms | js |
| string/startsWith-endsWith | 0.232ms | 0.208ms | 0.184ms | linear-memory |
| array/push-pop | 1.15ms | 0.409ms | 0.120ms | linear-memory |
| array/sort-i32 | 0.438ms | 0.509ms | 0.470ms | js |
| array/map-filter | 0.084ms | 0.046ms | 0.037ms | linear-memory |
| array/reduce | 1.51ms | 0.384ms | 0.097ms | linear-memory |
| array/indexOf | 2.65ms | 3.27ms | 2.94ms | js |
| array/slice | 0.018ms | 0.018ms | 0.006ms | linear-memory |
| array/reverse | 4.72ms | 1.94ms | 2.82ms | gc-native |
| array/forEach | 0.036ms | 0.011ms | 0.010ms | linear-memory |
| array/find | 0.166ms | 0.195ms | 0.173ms | js |
| dom/create-elements | 0.024ms | 2.56ms | 4.78ms | js |
| dom/set-attributes | 0.066ms | 6.16ms | 11.84ms | js |
| dom/read-attributes | 0.036ms | 3.16ms | 6.47ms | js |
| dom/modify-text | 0.017ms | 2.31ms | 4.45ms | js |
| mixed/csv-parse | 0.251ms | 0.406ms | 0.437ms | js |
| mixed/text-search | 0.195ms | 0.462ms | 0.386ms | js |
| mixed/fibonacci | 0.065ms | 0.160ms | 0.160ms | js |
| mixed/matrix-multiply | 0.110ms | 0.042ms | 0.035ms | linear-memory |
| mixed/sieve | 1.19ms | 0.554ms | 0.260ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 2.15 | 10.27 | 2.20 |
| string/concat-long | 1000 | 2.48 | 2.11 | 2.49 |
| string/indexOf | 1000 | 11.00 | 10.55 | 11.71 |
| string/includes | 1000 | 11.02 | 11.14 | 12.13 |
| string/split | 10000 | 24.93 | 31.47 | 29.85 |
| string/replace | 1000 | 51.07 | 43.39 | 48.90 |
| string/case-convert | 2000 | 17.46 | 30.31 | 33.87 |
| string/substring | 10000 | 5.41 | 12.12 | 13.93 |
| string/trim | 10000 | 9.71 | 20.12 | 22.02 |
| string/startsWith-endsWith | 20000 | 11.62 | 10.39 | 9.21 |
| array/map-filter | 30000 | 2.80 | 1.55 | 1.23 |
| array/indexOf | 1000 | 2651.12 | 3274.55 | 2940.35 |
| dom/create-elements | 2000 | 12.15 | 1278.94 | 2387.64 |
| dom/set-attributes | 6000 | 10.95 | 1026.62 | 1973.80 |
| dom/read-attributes | 3000 | 11.96 | 1054.06 | 2156.26 |
| dom/modify-text | 2000 | 8.27 | 1153.54 | 2225.83 |
| mixed/csv-parse | 11000 | 22.83 | 36.88 | 39.73 |
| mixed/text-search | 40000 | 4.88 | 11.54 | 9.64 |
| mixed/fibonacci | 10000 | 6.50 | 16.05 | 16.03 |
| mixed/matrix-multiply | 125000 | 0.88 | 0.34 | 0.28 |
| mixed/sieve | 200000 | 5.97 | 2.77 | 1.30 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 4.78x slower | 1.03x slower |
| string/concat-long | 1.17x faster | 1.01x slower |
| string/indexOf | 1.04x faster | 1.06x slower |
| string/includes | 1.01x slower | 1.10x slower |
| string/split | 1.26x slower | 1.20x slower |
| string/replace | 1.18x faster | 1.04x faster |
| string/case-convert | 1.74x slower | 1.94x slower |
| string/substring | 2.24x slower | 2.57x slower |
| string/trim | 2.07x slower | 2.27x slower |
| string/startsWith-endsWith | 1.12x faster | 1.26x faster |
| array/push-pop | 2.81x faster | 9.53x faster |
| array/sort-i32 | 1.16x slower | 1.07x slower |
| array/map-filter | 1.81x faster | 2.27x faster |
| array/reduce | 3.93x faster | 15.61x faster |
| array/indexOf | 1.24x slower | 1.11x slower |
| array/slice | 1.03x faster | 3.20x faster |
| array/reverse | 2.43x faster | 1.67x faster |
| array/forEach | 3.46x faster | 3.75x faster |
| array/find | 1.18x slower | 1.05x slower |
| dom/create-elements | 105.28x slower | 196.55x slower |
| dom/set-attributes | 93.75x slower | 180.24x slower |
| dom/read-attributes | 88.15x slower | 180.33x slower |
| dom/modify-text | 139.53x slower | 269.23x slower |
| mixed/csv-parse | 1.62x slower | 1.74x slower |
| mixed/text-search | 2.36x slower | 1.97x slower |
| mixed/fibonacci | 2.47x slower | 2.46x slower |
| mixed/matrix-multiply | 2.60x faster | 3.11x faster |
| mixed/sieve | 2.15x faster | 4.59x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.6KB | 3.6KB |
| string/concat-long | 1.3KB | 11.2KB |
| string/indexOf | 582B | 11.6KB |
| string/includes | 590B | 11.6KB |
| string/split | 48.9KB | 70.4KB |
| string/replace | 48.7KB | 70.2KB |
| string/case-convert | 50.7KB | 71.8KB |
| string/substring | 1.0KB | 10.4KB |
| string/trim | 39.1KB | 55.2KB |
| string/startsWith-endsWith | 40.4KB | 56.7KB |
| array/push-pop | 152B | 628B |
| array/sort-i32 | 626B | 1.2KB |
| array/map-filter | 609B | 1.2KB |
| array/reduce | 139B | 606B |
| array/indexOf | 220B | 678B |
| array/slice | 198B | 1.1KB |
| array/reverse | 196B | 756B |
| array/forEach | 139B | 606B |
| array/find | 4.5KB | 8.2KB |
| dom/create-elements | 192.8KB | 297.9KB |
| dom/set-attributes | 194.0KB | 299.7KB |
| dom/read-attributes | 198.3KB | 305.4KB |
| dom/modify-text | 196.0KB | 302.4KB |
| mixed/csv-parse | 61.0KB | 85.9KB |
| mixed/text-search | 49.8KB | 72.2KB |
| mixed/fibonacci | 416B | 451B |
| mixed/matrix-multiply | 939B | 2.1KB |
| mixed/sieve | 418B | 1.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 255.7ms | 57.33ms | 77.76ms | 66.98ms |
| string/concat-long | 156.8ms | 42.10ms | 130.0ms | 59.48ms |
| string/indexOf | 100.9ms | 33.31ms | 127.1ms | 67.31ms |
| string/includes | 91.42ms | 35.40ms | 93.28ms | 60.84ms |
| string/split | 375.2ms | 8434.6ms | 326.0ms | 3220.1ms |
| string/replace | 264.8ms | 3690.1ms | 265.7ms | 1388.4ms |
| string/case-convert | 178.5ms | 3365.5ms | 184.9ms | 9195.7ms |
| string/substring | 96.74ms | 29.95ms | 105.1ms | 54.86ms |
| string/trim | 169.8ms | 3389.5ms | 199.0ms | 13903.4ms |
| string/startsWith-endsWith | 198.1ms | 2886.5ms | 198.2ms | 3126.8ms |
| array/push-pop | 31.80ms | 24.06ms | 25.99ms | 24.61ms |
| array/sort-i32 | 60.47ms | 22.63ms | 42.17ms | 36.14ms |
| array/map-filter | 45.18ms | 23.41ms | 40.34ms | 39.35ms |
| array/reduce | 37.39ms | 22.35ms | 35.32ms | 25.20ms |
| array/indexOf | 39.00ms | 20.07ms | 34.01ms | 24.99ms |
| array/slice | 42.46ms | 19.87ms | 36.94ms | 29.16ms |
| array/reverse | 35.84ms | 19.19ms | 31.71ms | 25.62ms |
| array/forEach | 33.99ms | 15.26ms | 33.85ms | 23.90ms |
| array/find | 52.01ms | 87.59ms | 48.54ms | 121.5ms |
| dom/create-elements | 2103.0ms | 3335.7ms | 1692.2ms | 8676.3ms |
| dom/set-attributes | 1865.7ms | 1684.8ms | 1587.4ms | 9547.7ms |
| dom/read-attributes | 1528.4ms | 3850.6ms | 1327.0ms | 14623.4ms |
| dom/modify-text | 1411.1ms | 9228.6ms | 1284.0ms | 4254.4ms |
| mixed/csv-parse | 332.8ms | 14239.2ms | 286.1ms | 9468.2ms |
| mixed/text-search | 199.0ms | 9472.5ms | 312.9ms | 9058.4ms |
| mixed/fibonacci | 30.89ms | 21.31ms | 28.27ms | 35.40ms |
| mixed/matrix-multiply | 66.00ms | 24.82ms | 63.43ms | 37.29ms |
| mixed/sieve | 67.66ms | 32.63ms | 65.24ms | 37.78ms |
