# js2wasm Benchmark Results

Date: 2026-12-26
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.020ms | 0.099ms | 0.033ms | js |
| string/concat-long | 0.003ms | 0.002ms | 0.003ms | gc-native |
| string/indexOf | 0.011ms | 0.006ms | 0.007ms | gc-native |
| string/includes | 0.011ms | 0.006ms | 0.007ms | gc-native |
| string/split | 0.247ms | 0.276ms | 0.257ms | js |
| string/replace | 0.052ms | 0.036ms | 0.043ms | gc-native |
| string/case-convert | 0.035ms | 0.053ms | 0.060ms | js |
| string/substring | 0.055ms | 0.041ms | 0.060ms | gc-native |
| string/trim | 0.097ms | 0.139ms | 0.157ms | js |
| string/startsWith-endsWith | 0.230ms | 0.152ms | 0.116ms | linear-memory |
| array/push-pop | 1.11ms | 0.374ms | 0.104ms | linear-memory |
| array/sort-i32 | 0.450ms | 0.509ms | 0.469ms | js |
| array/map-filter | 0.086ms | 0.049ms | 0.039ms | linear-memory |
| array/reduce | 1.58ms | 0.386ms | 0.101ms | linear-memory |
| array/indexOf | 2.76ms | 3.54ms | 3.13ms | js |
| array/slice | 0.018ms | 0.017ms | 0.006ms | linear-memory |
| array/reverse | 4.99ms | 2.03ms | 2.95ms | gc-native |
| array/forEach | 0.040ms | 0.011ms | 0.010ms | linear-memory |
| array/find | 0.172ms | 0.204ms | 0.184ms | js |
| dom/create-elements | 0.026ms | 2.68ms | 5.17ms | js |
| dom/set-attributes | 0.067ms | 5.96ms | 12.98ms | js |
| dom/read-attributes | 0.037ms | 3.64ms | 7.08ms | js |
| dom/modify-text | 0.017ms | 2.56ms | 4.70ms | js |
| mixed/csv-parse | 0.274ms | 0.403ms | 0.471ms | js |
| mixed/text-search | 0.211ms | 0.373ms | 0.343ms | js |
| mixed/fibonacci | 0.067ms | 0.099ms | 0.100ms | js |
| mixed/matrix-multiply | 0.111ms | 0.044ms | 0.036ms | linear-memory |
| mixed/sieve | 1.17ms | 0.541ms | 0.320ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 1.97 | 9.94 | 3.35 |
| string/concat-long | 1000 | 2.51 | 2.11 | 2.51 |
| string/indexOf | 1000 | 11.13 | 5.74 | 7.09 |
| string/includes | 1000 | 11.39 | 6.08 | 7.30 |
| string/split | 10000 | 24.74 | 27.58 | 25.72 |
| string/replace | 1000 | 51.64 | 36.47 | 42.60 |
| string/case-convert | 2000 | 17.65 | 26.56 | 30.19 |
| string/substring | 10000 | 5.49 | 4.11 | 6.02 |
| string/trim | 10000 | 9.74 | 13.92 | 15.73 |
| string/startsWith-endsWith | 20000 | 11.48 | 7.59 | 5.80 |
| array/map-filter | 30000 | 2.86 | 1.62 | 1.30 |
| array/indexOf | 1000 | 2763.40 | 3541.64 | 3128.18 |
| dom/create-elements | 2000 | 12.76 | 1340.36 | 2583.39 |
| dom/set-attributes | 6000 | 11.21 | 994.02 | 2162.66 |
| dom/read-attributes | 3000 | 12.34 | 1211.84 | 2359.55 |
| dom/modify-text | 2000 | 8.70 | 1281.69 | 2349.31 |
| mixed/csv-parse | 11000 | 24.90 | 36.67 | 42.79 |
| mixed/text-search | 40000 | 5.28 | 9.33 | 8.58 |
| mixed/fibonacci | 10000 | 6.72 | 9.95 | 9.98 |
| mixed/matrix-multiply | 125000 | 0.89 | 0.35 | 0.28 |
| mixed/sieve | 200000 | 5.85 | 2.70 | 1.60 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 5.06x slower | 1.70x slower |
| string/concat-long | 1.19x faster | 1.00x faster |
| string/indexOf | 1.94x faster | 1.57x faster |
| string/includes | 1.87x faster | 1.56x faster |
| string/split | 1.12x slower | 1.04x slower |
| string/replace | 1.42x faster | 1.21x faster |
| string/case-convert | 1.50x slower | 1.71x slower |
| string/substring | 1.34x faster | 1.10x slower |
| string/trim | 1.43x slower | 1.62x slower |
| string/startsWith-endsWith | 1.51x faster | 1.98x faster |
| array/push-pop | 2.97x faster | 10.69x faster |
| array/sort-i32 | 1.13x slower | 1.04x slower |
| array/map-filter | 1.76x faster | 2.20x faster |
| array/reduce | 4.10x faster | 15.60x faster |
| array/indexOf | 1.28x slower | 1.13x slower |
| array/slice | 1.06x faster | 3.15x faster |
| array/reverse | 2.46x faster | 1.69x faster |
| array/forEach | 3.58x faster | 3.92x faster |
| array/find | 1.19x slower | 1.07x slower |
| dom/create-elements | 105.01x slower | 202.40x slower |
| dom/set-attributes | 88.70x slower | 192.98x slower |
| dom/read-attributes | 98.17x slower | 191.14x slower |
| dom/modify-text | 147.31x slower | 270.02x slower |
| mixed/csv-parse | 1.47x slower | 1.72x slower |
| mixed/text-search | 1.77x slower | 1.62x slower |
| mixed/fibonacci | 1.48x slower | 1.48x slower |
| mixed/matrix-multiply | 2.55x faster | 3.12x faster |
| mixed/sieve | 2.16x faster | 3.66x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.6KB | 3.6KB |
| string/concat-long | 1.3KB | 11.1KB |
| string/indexOf | 573B | 11.1KB |
| string/includes | 578B | 11.1KB |
| string/split | 48.9KB | 70.4KB |
| string/replace | 48.7KB | 70.2KB |
| string/case-convert | 50.7KB | 71.9KB |
| string/substring | 408B | 10.4KB |
| string/trim | 39.2KB | 55.2KB |
| string/startsWith-endsWith | 40.5KB | 56.7KB |
| array/push-pop | 146B | 613B |
| array/sort-i32 | 619B | 1.2KB |
| array/map-filter | 609B | 1.1KB |
| array/reduce | 139B | 606B |
| array/indexOf | 205B | 663B |
| array/slice | 198B | 1.1KB |
| array/reverse | 196B | 756B |
| array/forEach | 139B | 606B |
| array/find | 4.5KB | 8.2KB |
| dom/create-elements | 228.5KB | 383.6KB |
| dom/set-attributes | 229.6KB | 385.3KB |
| dom/read-attributes | 234.0KB | 391.1KB |
| dom/modify-text | 231.7KB | 387.8KB |
| mixed/csv-parse | 61.0KB | 85.9KB |
| mixed/text-search | 49.8KB | 72.1KB |
| mixed/fibonacci | 383B | 418B |
| mixed/matrix-multiply | 933B | 2.1KB |
| mixed/sieve | 418B | 1.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 246.5ms | 56.50ms | 76.24ms | 68.54ms |
| string/concat-long | 154.8ms | 40.00ms | 119.8ms | 49.10ms |
| string/indexOf | 106.9ms | 30.51ms | 121.2ms | 57.48ms |
| string/includes | 116.4ms | 40.94ms | 96.71ms | 54.22ms |
| string/split | 377.4ms | 8359.8ms | 360.0ms | 13653.5ms |
| string/replace | 335.2ms | 3125.3ms | 322.5ms | 1384.9ms |
| string/case-convert | 186.9ms | 3151.8ms | 200.3ms | 3799.9ms |
| string/substring | 88.49ms | 26.99ms | 98.35ms | 44.37ms |
| string/trim | 144.3ms | 1384.0ms | 181.3ms | 3178.3ms |
| string/startsWith-endsWith | 156.3ms | 13200.8ms | 212.7ms | 13747.0ms |
| array/push-pop | 38.80ms | 21.19ms | 29.73ms | 25.11ms |
| array/sort-i32 | 54.01ms | 21.55ms | 47.41ms | 36.31ms |
| array/map-filter | 48.94ms | 22.98ms | 46.14ms | 34.25ms |
| array/reduce | 31.90ms | 22.41ms | 32.30ms | 23.53ms |
| array/indexOf | 44.00ms | 20.40ms | 37.96ms | 25.15ms |
| array/slice | 36.46ms | 18.89ms | 39.75ms | 34.83ms |
| array/reverse | 32.29ms | 19.24ms | 31.29ms | 25.99ms |
| array/forEach | 36.07ms | 17.81ms | 37.60ms | 24.24ms |
| array/find | 56.99ms | 95.25ms | 53.07ms | 131.3ms |
| dom/create-elements | 2901.0ms | 1724.6ms | 2580.6ms | 4311.6ms |
| dom/set-attributes | 2251.7ms | 3992.6ms | 2692.5ms | 4283.1ms |
| dom/read-attributes | 2303.6ms | 8951.7ms | 2487.2ms | 14949.9ms |
| dom/modify-text | 2087.5ms | 3942.0ms | 2578.5ms | 4660.5ms |
| mixed/csv-parse | 389.3ms | 3777.4ms | 343.1ms | 8892.8ms |
| mixed/text-search | 238.3ms | 8955.4ms | 314.9ms | 3925.0ms |
| mixed/fibonacci | 72.00ms | 23.18ms | 55.55ms | 21.15ms |
| mixed/matrix-multiply | 70.96ms | 27.07ms | 61.96ms | 37.56ms |
| mixed/sieve | 65.86ms | 45.40ms | 61.54ms | 37.74ms |
