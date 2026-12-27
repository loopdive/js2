# js2wasm Benchmark Results

Date: 2026-12-27
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.033ms | 0.134ms | 0.031ms | linear-memory |
| string/concat-long | 0.003ms | 0.004ms | 0.003ms | linear-memory |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.008ms | gc-native |
| string/split | 0.269ms | 0.388ms | 0.287ms | js |
| string/replace | 0.066ms | 0.048ms | 0.051ms | gc-native |
| string/case-convert | 0.043ms | 0.063ms | 0.069ms | js |
| string/substring | 0.084ms | 0.051ms | 0.069ms | gc-native |
| string/trim | 0.113ms | 0.185ms | 0.236ms | js |
| string/startsWith-endsWith | 0.390ms | 0.199ms | 0.157ms | linear-memory |
| array/push-pop | 1.02ms | 0.342ms | 0.375ms | gc-native |
| array/sort-i32 | 0.486ms | 0.532ms | 0.532ms | js |
| array/map-filter | 0.093ms | 0.064ms | 0.064ms | linear-memory |
| array/reduce | 1.65ms | 0.331ms | 0.253ms | linear-memory |
| array/indexOf | 4.21ms | 4.81ms | 4.62ms | js |
| array/slice | 0.018ms | 0.023ms | 0.006ms | linear-memory |
| array/reverse | 5.31ms | 2.94ms | 3.95ms | gc-native |
| array/forEach | 0.038ms | 0.017ms | 0.025ms | gc-native |
| array/find | 0.226ms | 0.359ms | 0.301ms | js |
| dom/create-elements | 0.034ms | 2.16ms | 3.09ms | js |
| dom/set-attributes | 0.094ms | 5.13ms | 7.53ms | js |
| dom/read-attributes | 0.042ms | 2.86ms | 3.94ms | js |
| dom/modify-text | 0.033ms | 2.13ms | 1.94ms | js |
| mixed/csv-parse | 0.318ms | 0.584ms | 0.508ms | js |
| mixed/text-search | 0.336ms | 0.432ms | 0.388ms | js |
| mixed/fibonacci | 0.106ms | 0.122ms | 0.121ms | js |
| mixed/matrix-multiply | 0.147ms | 0.067ms | 0.057ms | linear-memory |
| mixed/sieve | 1.26ms | 0.595ms | 0.421ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 3.35 | 13.37 | 3.08 |
| string/concat-long | 1000 | 3.09 | 3.69 | 3.00 |
| string/indexOf | 1000 | 12.27 | 6.83 | 7.67 |
| string/includes | 1000 | 12.28 | 7.07 | 7.74 |
| string/split | 10000 | 26.88 | 38.79 | 28.66 |
| string/replace | 1000 | 66.19 | 47.68 | 51.41 |
| string/case-convert | 2000 | 21.57 | 31.41 | 34.73 |
| string/substring | 10000 | 8.35 | 5.12 | 6.90 |
| string/trim | 10000 | 11.34 | 18.50 | 23.64 |
| string/startsWith-endsWith | 20000 | 19.48 | 9.93 | 7.86 |
| array/map-filter | 30000 | 3.09 | 2.14 | 2.13 |
| array/indexOf | 1000 | 4213.23 | 4811.30 | 4620.41 |
| dom/create-elements | 2000 | 16.77 | 1078.79 | 1544.33 |
| dom/set-attributes | 6000 | 15.67 | 855.16 | 1254.22 |
| dom/read-attributes | 3000 | 14.12 | 954.95 | 1314.06 |
| dom/modify-text | 2000 | 16.73 | 1063.63 | 968.40 |
| mixed/csv-parse | 11000 | 28.91 | 53.13 | 46.22 |
| mixed/text-search | 40000 | 8.40 | 10.80 | 9.69 |
| mixed/fibonacci | 10000 | 10.64 | 12.17 | 12.15 |
| mixed/matrix-multiply | 125000 | 1.18 | 0.54 | 0.45 |
| mixed/sieve | 200000 | 6.28 | 2.97 | 2.10 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 3.99x slower | 1.09x faster |
| string/concat-long | 1.19x slower | 1.03x faster |
| string/indexOf | 1.80x faster | 1.60x faster |
| string/includes | 1.74x faster | 1.59x faster |
| string/split | 1.44x slower | 1.07x slower |
| string/replace | 1.39x faster | 1.29x faster |
| string/case-convert | 1.46x slower | 1.61x slower |
| string/substring | 1.63x faster | 1.21x faster |
| string/trim | 1.63x slower | 2.09x slower |
| string/startsWith-endsWith | 1.96x faster | 2.48x faster |
| array/push-pop | 2.97x faster | 2.71x faster |
| array/sort-i32 | 1.09x slower | 1.09x slower |
| array/map-filter | 1.44x faster | 1.45x faster |
| array/reduce | 4.98x faster | 6.51x faster |
| array/indexOf | 1.14x slower | 1.10x slower |
| array/slice | 1.32x slower | 2.94x faster |
| array/reverse | 1.81x faster | 1.35x faster |
| array/forEach | 2.23x faster | 1.49x faster |
| array/find | 1.59x slower | 1.33x slower |
| dom/create-elements | 64.32x slower | 92.07x slower |
| dom/set-attributes | 54.56x slower | 80.02x slower |
| dom/read-attributes | 67.62x slower | 93.04x slower |
| dom/modify-text | 63.59x slower | 57.90x slower |
| mixed/csv-parse | 1.84x slower | 1.60x slower |
| mixed/text-search | 1.29x slower | 1.15x slower |
| mixed/fibonacci | 1.14x slower | 1.14x slower |
| mixed/matrix-multiply | 2.19x faster | 2.59x faster |
| mixed/sieve | 2.11x faster | 2.98x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.7KB | 4.7KB |
| string/concat-long | 1.4KB | 12.9KB |
| string/indexOf | 573B | 12.5KB |
| string/includes | 578B | 12.5KB |
| string/split | 50.0KB | 72.7KB |
| string/replace | 49.8KB | 72.3KB |
| string/case-convert | 51.5KB | 74.4KB |
| string/substring | 408B | 12.2KB |
| string/trim | 40.0KB | 57.7KB |
| string/startsWith-endsWith | 41.3KB | 59.1KB |
| array/push-pop | 146B | 460B |
| array/sort-i32 | 619B | 1.1KB |
| array/map-filter | 609B | 1.0KB |
| array/reduce | 139B | 453B |
| array/indexOf | 205B | 510B |
| array/slice | 198B | 1.9KB |
| array/reverse | 196B | 603B |
| array/forEach | 139B | 453B |
| array/find | 4.5KB | 7.5KB |
| dom/create-elements | 196.7KB | 261.2KB |
| dom/set-attributes | 197.9KB | 262.7KB |
| dom/read-attributes | 223.5KB | 317.1KB |
| dom/modify-text | 221.0KB | 314.2KB |
| mixed/csv-parse | 62.8KB | 88.5KB |
| mixed/text-search | 50.7KB | 74.1KB |
| mixed/fibonacci | 383B | 418B |
| mixed/matrix-multiply | 933B | 2.9KB |
| mixed/sieve | 418B | 2.5KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 297.8ms | 73.71ms | 92.02ms | 54.28ms |
| string/concat-long | 158.2ms | 36.13ms | 138.8ms | 59.54ms |
| string/indexOf | 112.1ms | 28.41ms | 120.2ms | 63.71ms |
| string/includes | 95.69ms | 34.25ms | 103.3ms | 58.09ms |
| string/split | 398.8ms | 11752.3ms | 363.8ms | 2869.2ms |
| string/replace | 280.9ms | 1374.0ms | 293.0ms | 2721.2ms |
| string/case-convert | 183.6ms | 1436.9ms | 220.4ms | 6475.9ms |
| string/substring | 79.09ms | 26.03ms | 102.1ms | 50.79ms |
| string/trim | 150.2ms | 6952.9ms | 181.7ms | 12012.8ms |
| string/startsWith-endsWith | 165.9ms | 1428.0ms | 187.3ms | 2991.2ms |
| array/push-pop | 33.06ms | 17.07ms | 29.79ms | 18.29ms |
| array/sort-i32 | 58.84ms | 17.39ms | 42.21ms | 29.35ms |
| array/map-filter | 48.43ms | 22.85ms | 41.93ms | 22.82ms |
| array/reduce | 30.85ms | 17.70ms | 32.06ms | 17.10ms |
| array/indexOf | 34.81ms | 15.89ms | 34.82ms | 18.15ms |
| array/slice | 35.67ms | 23.44ms | 35.23ms | 40.25ms |
| array/reverse | 28.21ms | 15.22ms | 28.29ms | 20.27ms |
| array/forEach | 31.66ms | 15.39ms | 30.82ms | 17.17ms |
| array/find | 46.59ms | 89.22ms | 47.19ms | 125.5ms |
| dom/create-elements | 2517.3ms | 1880.0ms | 2072.6ms | 6773.4ms |
| dom/set-attributes | 1959.7ms | 7461.2ms | 1752.0ms | 1838.7ms |
| dom/read-attributes | 2078.0ms | 1917.4ms | 1971.8ms | 3377.0ms |
| dom/modify-text | 1996.0ms | 3280.8ms | 1922.0ms | 2147.8ms |
| mixed/csv-parse | 375.4ms | 1474.8ms | 348.7ms | 1559.7ms |
| mixed/text-search | 234.3ms | 2808.6ms | 260.3ms | 7692.4ms |
| mixed/fibonacci | 69.49ms | 19.85ms | 54.13ms | 18.89ms |
| mixed/matrix-multiply | 62.57ms | 21.65ms | 56.91ms | 41.73ms |
| mixed/sieve | 57.87ms | 30.78ms | 51.68ms | 43.22ms |
