# js2wasm Benchmark Results

Date: 2026-12-26
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.026ms | 0.133ms | 0.033ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.004ms | gc-native |
| string/indexOf | 0.015ms | 0.007ms | 0.010ms | gc-native |
| string/includes | 0.015ms | 0.008ms | 0.010ms | gc-native |
| string/split | 0.327ms | 0.409ms | 0.353ms | js |
| string/replace | 0.074ms | 0.048ms | 0.055ms | gc-native |
| string/case-convert | 0.045ms | 0.064ms | 0.073ms | js |
| string/substring | 0.081ms | 0.047ms | 0.077ms | gc-native |
| string/trim | 0.134ms | 0.174ms | 0.191ms | js |
| string/startsWith-endsWith | 0.322ms | 0.201ms | 0.138ms | linear-memory |
| array/push-pop | 1.42ms | 0.476ms | 0.144ms | linear-memory |
| array/sort-i32 | 0.664ms | 0.599ms | 0.549ms | linear-memory |
| array/map-filter | 0.109ms | 0.059ms | 0.048ms | linear-memory |
| array/reduce | 1.96ms | 0.502ms | 0.158ms | linear-memory |
| array/indexOf | 3.46ms | 4.38ms | 4.25ms | js |
| array/slice | 0.032ms | 0.014ms | 0.009ms | linear-memory |
| array/reverse | 6.87ms | 2.91ms | 4.57ms | gc-native |
| array/forEach | 0.043ms | 0.017ms | 0.016ms | linear-memory |
| array/find | 0.215ms | 0.300ms | 0.249ms | js |
| dom/create-elements | 0.031ms | 3.38ms | 6.61ms | js |
| dom/set-attributes | 0.087ms | 7.64ms | 16.06ms | js |
| dom/read-attributes | 0.048ms | 4.37ms | 8.60ms | js |
| dom/modify-text | 0.024ms | 3.08ms | 5.74ms | js |
| mixed/csv-parse | 0.366ms | 0.588ms | 0.843ms | js |
| mixed/text-search | 0.313ms | 0.422ms | 0.444ms | js |
| mixed/fibonacci | 0.097ms | 0.150ms | 0.150ms | js |
| mixed/matrix-multiply | 0.149ms | 0.056ms | 0.050ms | linear-memory |
| mixed/sieve | 1.48ms | 0.658ms | 0.402ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 2.60 | 13.33 | 3.30 |
| string/concat-long | 1000 | 3.37 | 3.05 | 4.05 |
| string/indexOf | 1000 | 14.79 | 7.35 | 10.14 |
| string/includes | 1000 | 14.58 | 7.58 | 10.21 |
| string/split | 10000 | 32.65 | 40.94 | 35.29 |
| string/replace | 1000 | 74.45 | 47.72 | 54.75 |
| string/case-convert | 2000 | 22.45 | 31.80 | 36.41 |
| string/substring | 10000 | 8.07 | 4.65 | 7.73 |
| string/trim | 10000 | 13.43 | 17.39 | 19.07 |
| string/startsWith-endsWith | 20000 | 16.09 | 10.06 | 6.88 |
| array/map-filter | 30000 | 3.64 | 1.97 | 1.59 |
| array/indexOf | 1000 | 3462.75 | 4382.66 | 4248.38 |
| dom/create-elements | 2000 | 15.62 | 1690.62 | 3306.18 |
| dom/set-attributes | 6000 | 14.50 | 1272.64 | 2677.04 |
| dom/read-attributes | 3000 | 15.99 | 1457.60 | 2866.73 |
| dom/modify-text | 2000 | 11.91 | 1540.38 | 2870.62 |
| mixed/csv-parse | 11000 | 33.23 | 53.49 | 76.60 |
| mixed/text-search | 40000 | 7.82 | 10.56 | 11.09 |
| mixed/fibonacci | 10000 | 9.72 | 14.99 | 14.98 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.45 | 0.40 |
| mixed/sieve | 200000 | 7.42 | 3.29 | 2.01 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 5.13x slower | 1.27x slower |
| string/concat-long | 1.11x faster | 1.20x slower |
| string/indexOf | 2.01x faster | 1.46x faster |
| string/includes | 1.92x faster | 1.43x faster |
| string/split | 1.25x slower | 1.08x slower |
| string/replace | 1.56x faster | 1.36x faster |
| string/case-convert | 1.42x slower | 1.62x slower |
| string/substring | 1.73x faster | 1.04x faster |
| string/trim | 1.30x slower | 1.42x slower |
| string/startsWith-endsWith | 1.60x faster | 2.34x faster |
| array/push-pop | 2.98x faster | 9.82x faster |
| array/sort-i32 | 1.11x faster | 1.21x faster |
| array/map-filter | 1.85x faster | 2.30x faster |
| array/reduce | 3.91x faster | 12.39x faster |
| array/indexOf | 1.27x slower | 1.23x slower |
| array/slice | 2.19x faster | 3.43x faster |
| array/reverse | 2.36x faster | 1.50x faster |
| array/forEach | 2.62x faster | 2.75x faster |
| array/find | 1.40x slower | 1.16x slower |
| dom/create-elements | 108.22x slower | 211.64x slower |
| dom/set-attributes | 87.79x slower | 184.67x slower |
| dom/read-attributes | 91.15x slower | 179.28x slower |
| dom/modify-text | 129.39x slower | 241.12x slower |
| mixed/csv-parse | 1.61x slower | 2.31x slower |
| mixed/text-search | 1.35x slower | 1.42x slower |
| mixed/fibonacci | 1.54x slower | 1.54x slower |
| mixed/matrix-multiply | 2.67x faster | 2.98x faster |
| mixed/sieve | 2.26x faster | 3.69x faster |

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
| string/concat-short | 312.7ms | 58.54ms | 94.22ms | 73.58ms |
| string/concat-long | 179.1ms | 41.10ms | 148.2ms | 54.68ms |
| string/indexOf | 128.9ms | 30.18ms | 136.1ms | 66.14ms |
| string/includes | 110.4ms | 38.03ms | 115.8ms | 55.14ms |
| string/split | 467.9ms | 3061.8ms | 391.9ms | 3779.5ms |
| string/replace | 332.2ms | 8621.0ms | 338.9ms | 9155.6ms |
| string/case-convert | 212.2ms | 8927.2ms | 296.1ms | 8874.6ms |
| string/substring | 107.5ms | 37.91ms | 122.3ms | 48.74ms |
| string/trim | 200.2ms | 8517.2ms | 215.5ms | 3634.0ms |
| string/startsWith-endsWith | 197.3ms | 14008.5ms | 263.8ms | 3449.4ms |
| array/push-pop | 37.83ms | 21.51ms | 33.29ms | 28.55ms |
| array/sort-i32 | 71.69ms | 25.11ms | 55.90ms | 35.83ms |
| array/map-filter | 53.09ms | 27.36ms | 53.89ms | 37.39ms |
| array/reduce | 40.71ms | 23.23ms | 38.14ms | 23.48ms |
| array/indexOf | 50.84ms | 17.52ms | 41.11ms | 28.27ms |
| array/slice | 47.81ms | 19.31ms | 43.87ms | 29.99ms |
| array/reverse | 35.87ms | 17.99ms | 34.92ms | 42.53ms |
| array/forEach | 38.82ms | 16.87ms | 38.88ms | 25.65ms |
| array/find | 68.44ms | 113.3ms | 60.95ms | 144.6ms |
| dom/create-elements | 3507.2ms | 14298.4ms | 3080.7ms | 2582.7ms |
| dom/set-attributes | 2802.1ms | 3952.5ms | 3014.0ms | 10531.8ms |
| dom/read-attributes | 2831.6ms | 9665.1ms | 2996.5ms | 10448.0ms |
| dom/modify-text | 2651.7ms | 14947.7ms | 3144.9ms | 4667.0ms |
| mixed/csv-parse | 454.1ms | 4240.9ms | 454.4ms | 3946.5ms |
| mixed/text-search | 342.0ms | 1561.3ms | 338.9ms | 3788.1ms |
| mixed/fibonacci | 88.10ms | 20.25ms | 63.08ms | 20.63ms |
| mixed/matrix-multiply | 89.51ms | 41.45ms | 74.38ms | 41.24ms |
| mixed/sieve | 79.57ms | 33.35ms | 79.73ms | 40.32ms |
