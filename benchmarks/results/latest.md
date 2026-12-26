# js2wasm Benchmark Results

Date: 2026-12-26
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.048ms | 0.188ms | 0.028ms | linear-memory |
| string/concat-long | 0.004ms | 0.004ms | 0.003ms | linear-memory |
| string/indexOf | 0.012ms | 0.007ms | 0.007ms | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.007ms | gc-native |
| string/split | 0.274ms | 0.603ms | 0.268ms | linear-memory |
| string/replace | 0.071ms | 0.050ms | 0.047ms | linear-memory |
| string/case-convert | 0.043ms | 0.061ms | 0.065ms | js |
| string/substring | 0.120ms | 0.047ms | 0.064ms | gc-native |
| string/trim | 0.232ms | 0.173ms | 0.222ms | gc-native |
| string/startsWith-endsWith | 0.359ms | 0.186ms | 0.147ms | linear-memory |
| array/push-pop | 1.10ms | 0.373ms | 0.347ms | linear-memory |
| array/sort-i32 | 0.463ms | 0.501ms | 0.492ms | js |
| array/map-filter | 0.111ms | 0.073ms | 0.059ms | linear-memory |
| array/reduce | 1.73ms | 0.365ms | 0.235ms | linear-memory |
| array/indexOf | 4.32ms | 4.46ms | 4.31ms | linear-memory |
| array/slice | 0.033ms | 0.031ms | 0.006ms | linear-memory |
| array/reverse | 4.95ms | 2.72ms | 3.72ms | gc-native |
| array/forEach | 0.052ms | 0.015ms | 0.023ms | gc-native |
| array/find | 0.219ms | 0.334ms | 0.279ms | js |
| dom/create-elements | 0.057ms | 2.81ms | 5.01ms | js |
| dom/set-attributes | 0.109ms | 7.04ms | 13.46ms | js |
| dom/read-attributes | 0.066ms | 3.61ms | 6.86ms | js |
| dom/modify-text | 0.051ms | 2.65ms | 4.79ms | js |
| mixed/csv-parse | 0.743ms | 0.723ms | 0.476ms | linear-memory |
| mixed/text-search | 0.305ms | 0.400ms | 0.369ms | js |
| mixed/fibonacci | 0.099ms | 0.113ms | 0.113ms | js |
| mixed/matrix-multiply | 0.162ms | 0.068ms | 0.055ms | linear-memory |
| mixed/sieve | 1.40ms | 0.633ms | 0.398ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 4.77 | 18.84 | 2.84 |
| string/concat-long | 1000 | 3.70 | 4.43 | 2.79 |
| string/indexOf | 1000 | 11.80 | 6.61 | 7.23 |
| string/includes | 1000 | 11.80 | 6.87 | 7.34 |
| string/split | 10000 | 27.39 | 60.31 | 26.77 |
| string/replace | 1000 | 70.63 | 50.37 | 46.98 |
| string/case-convert | 2000 | 21.71 | 30.42 | 32.31 |
| string/substring | 10000 | 12.04 | 4.75 | 6.42 |
| string/trim | 10000 | 23.19 | 17.30 | 22.17 |
| string/startsWith-endsWith | 20000 | 17.96 | 9.30 | 7.36 |
| array/map-filter | 30000 | 3.72 | 2.43 | 1.95 |
| array/indexOf | 1000 | 4320.02 | 4464.25 | 4309.22 |
| dom/create-elements | 2000 | 28.67 | 1405.20 | 2507.02 |
| dom/set-attributes | 6000 | 18.16 | 1173.35 | 2243.81 |
| dom/read-attributes | 3000 | 22.00 | 1203.06 | 2286.12 |
| dom/modify-text | 2000 | 25.35 | 1325.79 | 2394.38 |
| mixed/csv-parse | 11000 | 67.57 | 65.71 | 43.31 |
| mixed/text-search | 40000 | 7.63 | 10.00 | 9.23 |
| mixed/fibonacci | 10000 | 9.88 | 11.28 | 11.29 |
| mixed/matrix-multiply | 125000 | 1.29 | 0.55 | 0.44 |
| mixed/sieve | 200000 | 6.99 | 3.17 | 1.99 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 3.95x slower | 1.68x faster |
| string/concat-long | 1.20x slower | 1.33x faster |
| string/indexOf | 1.79x faster | 1.63x faster |
| string/includes | 1.72x faster | 1.61x faster |
| string/split | 2.20x slower | 1.02x faster |
| string/replace | 1.40x faster | 1.50x faster |
| string/case-convert | 1.40x slower | 1.49x slower |
| string/substring | 2.54x faster | 1.88x faster |
| string/trim | 1.34x faster | 1.05x faster |
| string/startsWith-endsWith | 1.93x faster | 2.44x faster |
| array/push-pop | 2.96x faster | 3.18x faster |
| array/sort-i32 | 1.08x slower | 1.06x slower |
| array/map-filter | 1.53x faster | 1.90x faster |
| array/reduce | 4.74x faster | 7.36x faster |
| array/indexOf | 1.03x slower | 1.00x faster |
| array/slice | 1.04x faster | 5.39x faster |
| array/reverse | 1.82x faster | 1.33x faster |
| array/forEach | 3.39x faster | 2.22x faster |
| array/find | 1.53x slower | 1.27x slower |
| dom/create-elements | 49.02x slower | 87.45x slower |
| dom/set-attributes | 64.61x slower | 123.56x slower |
| dom/read-attributes | 54.69x slower | 103.93x slower |
| dom/modify-text | 52.30x slower | 94.46x slower |
| mixed/csv-parse | 1.03x faster | 1.56x faster |
| mixed/text-search | 1.31x slower | 1.21x slower |
| mixed/fibonacci | 1.14x slower | 1.14x slower |
| mixed/matrix-multiply | 2.36x faster | 2.93x faster |
| mixed/sieve | 2.21x faster | 3.52x faster |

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
| string/concat-short | 280.3ms | 55.36ms | 93.22ms | 66.06ms |
| string/concat-long | 168.2ms | 36.10ms | 140.7ms | 48.43ms |
| string/indexOf | 119.4ms | 30.91ms | 130.4ms | 57.60ms |
| string/includes | 105.3ms | 32.79ms | 106.1ms | 50.91ms |
| string/split | 443.9ms | 3082.7ms | 372.5ms | 8471.0ms |
| string/replace | 393.4ms | 1415.6ms | 362.5ms | 3209.0ms |
| string/case-convert | 220.6ms | 3255.2ms | 219.2ms | 1544.4ms |
| string/substring | 94.27ms | 25.34ms | 106.3ms | 42.96ms |
| string/trim | 183.7ms | 2828.8ms | 195.6ms | 8782.6ms |
| string/startsWith-endsWith | 180.4ms | 8833.8ms | 193.4ms | 8533.8ms |
| array/push-pop | 38.03ms | 22.26ms | 31.73ms | 22.19ms |
| array/sort-i32 | 72.74ms | 18.59ms | 57.26ms | 33.42ms |
| array/map-filter | 51.04ms | 24.20ms | 50.35ms | 35.01ms |
| array/reduce | 41.98ms | 21.24ms | 38.13ms | 22.33ms |
| array/indexOf | 48.05ms | 14.86ms | 40.39ms | 23.20ms |
| array/slice | 44.72ms | 16.81ms | 47.18ms | 29.37ms |
| array/reverse | 35.89ms | 17.42ms | 34.34ms | 22.77ms |
| array/forEach | 41.08ms | 18.30ms | 36.56ms | 21.64ms |
| array/find | 69.14ms | 88.68ms | 59.48ms | 123.7ms |
| dom/create-elements | 3152.4ms | 3711.9ms | 2728.0ms | 9999.2ms |
| dom/set-attributes | 2474.1ms | 9146.8ms | 2563.8ms | 4570.0ms |
| dom/read-attributes | 2516.9ms | 1799.9ms | 2529.9ms | 4724.8ms |
| dom/modify-text | 2361.3ms | 1847.0ms | 2656.1ms | 9982.5ms |
| mixed/csv-parse | 445.8ms | 9130.0ms | 390.9ms | 1535.8ms |
| mixed/text-search | 270.2ms | 1518.4ms | 290.6ms | 9225.8ms |
| mixed/fibonacci | 78.91ms | 22.27ms | 56.75ms | 19.82ms |
| mixed/matrix-multiply | 77.34ms | 22.28ms | 71.34ms | 34.46ms |
| mixed/sieve | 85.15ms | 26.71ms | 84.67ms | 35.06ms |
