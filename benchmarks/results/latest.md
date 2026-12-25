# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.028ms | 0.035ms | 0.138ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.013ms | js |
| string/indexOf | 0.015ms | 0.014ms | 0.039ms | gc-native |
| string/includes | 0.015ms | 0.014ms | 0.028ms | gc-native |
| string/split | 0.326ms | 1.32ms | 1.90ms | js |
| string/replace | 0.075ms | 0.078ms | 0.083ms | js |
| string/case-convert | 0.045ms | 0.073ms | 0.314ms | js |
| string/substring | 0.081ms | 0.137ms | 0.210ms | js |
| string/trim | 0.135ms | 0.226ms | 0.659ms | js |
| string/startsWith-endsWith | 0.321ms | 0.269ms | 0.203ms | linear-memory |
| array/push-pop | 1.34ms | 0.496ms | 0.158ms | linear-memory |
| array/sort-i32 | 0.655ms | 0.608ms | 0.566ms | linear-memory |
| array/map-filter | 0.112ms | 0.059ms | 0.130ms | gc-native |
| array/reduce | 1.34ms | 0.497ms | 0.157ms | linear-memory |
| array/indexOf | 3.46ms | 4.15ms | 4.39ms | js |
| array/slice | 0.033ms | 0.014ms | 0.011ms | linear-memory |
| array/reverse | 6.86ms | 2.91ms | 4.64ms | gc-native |
| array/forEach | 0.043ms | 0.017ms | 0.016ms | linear-memory |
| array/find | 0.213ms | 0.302ms | 0.248ms | js |
| dom/create-elements | 0.037ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.086ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.050ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.023ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.365ms | 1.05ms | 1.52ms | js |
| mixed/text-search | 0.312ms | 0.623ms | 0.531ms | js |
| mixed/fibonacci | 0.097ms | 0.240ms | 1.08ms | js |
| mixed/matrix-multiply | 0.149ms | 0.062ms | 0.059ms | linear-memory |
| mixed/sieve | 1.46ms | 0.652ms | 1.11ms | gc-native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 2.78 | 3.51 | 13.79 |
| string/concat-long | 1000 | 3.02 | 3.23 | 12.66 |
| string/indexOf | 1000 | 14.79 | 13.51 | 38.88 |
| string/includes | 1000 | 14.56 | 13.65 | 28.09 |
| string/split | 10000 | 32.64 | 131.57 | 190.37 |
| string/replace | 1000 | 75.10 | 78.47 | 83.45 |
| string/case-convert | 2000 | 22.52 | 36.43 | 156.82 |
| string/substring | 10000 | 8.07 | 13.68 | 21.00 |
| string/trim | 10000 | 13.48 | 22.56 | 65.90 |
| string/startsWith-endsWith | 20000 | 16.03 | 13.45 | 10.14 |
| array/map-filter | 30000 | 3.74 | 1.97 | 4.34 |
| array/indexOf | 1000 | 3463.11 | 4150.40 | 4385.56 |
| dom/create-elements | 2000 | 18.36 | — | — |
| dom/set-attributes | 6000 | 14.40 | — | — |
| dom/read-attributes | 3000 | 16.62 | — | — |
| dom/modify-text | 2000 | 11.41 | — | — |
| mixed/csv-parse | 11000 | 33.18 | 95.39 | 138.39 |
| mixed/text-search | 40000 | 7.80 | 15.58 | 13.27 |
| mixed/fibonacci | 10000 | 9.72 | 24.02 | 108.38 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.50 | 0.47 |
| mixed/sieve | 200000 | 7.30 | 3.26 | 5.55 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.26x slower | 4.96x slower |
| string/concat-long | 1.07x slower | 4.19x slower |
| string/indexOf | 1.09x faster | 2.63x slower |
| string/includes | 1.07x faster | 1.93x slower |
| string/split | 4.03x slower | 5.83x slower |
| string/replace | 1.04x slower | 1.11x slower |
| string/case-convert | 1.62x slower | 6.96x slower |
| string/substring | 1.70x slower | 2.60x slower |
| string/trim | 1.67x slower | 4.89x slower |
| string/startsWith-endsWith | 1.19x faster | 1.58x faster |
| array/push-pop | 2.70x faster | 8.51x faster |
| array/sort-i32 | 1.08x faster | 1.16x faster |
| array/map-filter | 1.90x faster | 1.16x slower |
| array/reduce | 2.71x faster | 8.56x faster |
| array/indexOf | 1.20x slower | 1.27x slower |
| array/slice | 2.33x faster | 2.99x faster |
| array/reverse | 2.35x faster | 1.48x faster |
| array/forEach | 2.59x faster | 2.76x faster |
| array/find | 1.42x slower | 1.17x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 2.87x slower | 4.17x slower |
| mixed/text-search | 2.00x slower | 1.70x slower |
| mixed/fibonacci | 2.47x slower | 11.15x slower |
| mixed/matrix-multiply | 2.39x faster | 2.53x faster |
| mixed/sieve | 2.24x faster | 1.32x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 28.2KB | 40.6KB |
| string/concat-long | 747B | 10.7KB |
| string/indexOf | 453B | 11.4KB |
| string/includes | 461B | 11.4KB |
| string/split | 46.7KB | 67.5KB |
| string/replace | 47.2KB | 68.3KB |
| string/case-convert | 51.6KB | 76.4KB |
| string/substring | 836B | 10.2KB |
| string/trim | 40.1KB | 59.8KB |
| string/startsWith-endsWith | 41.4KB | 61.4KB |
| array/push-pop | 185B | 20.7KB |
| array/sort-i32 | 654B | 21.2KB |
| array/map-filter | 637B | 21.2KB |
| array/reduce | 172B | 20.7KB |
| array/indexOf | 253B | 22.1KB |
| array/slice | 231B | 22.5KB |
| array/reverse | 229B | 20.8KB |
| array/forEach | 172B | 20.7KB |
| array/find | 34.6KB | 49.2KB |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 58.9KB | 82.6KB |
| mixed/text-search | 48.4KB | 70.3KB |
| mixed/fibonacci | 411B | 1.1KB |
| mixed/matrix-multiply | 963B | 22.1KB |
| mixed/sieve | 451B | 21.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 665.0ms | 1925.0ms | 352.0ms | 1935.2ms |
| string/concat-long | 182.7ms | 530.6ms | 196.8ms | 644.1ms |
| string/indexOf | 171.8ms | 520.4ms | 177.1ms | 666.1ms |
| string/includes | 161.9ms | 495.0ms | 158.8ms | 674.7ms |
| string/split | 439.3ms | 2152.3ms | 424.8ms | 2305.8ms |
| string/replace | 350.6ms | 2097.3ms | 367.0ms | 2307.9ms |
| string/case-convert | 307.4ms | 2193.7ms | 350.4ms | 2409.1ms |
| string/substring | 192.0ms | 512.7ms | 168.7ms | 625.6ms |
| string/trim | 314.4ms | 2134.6ms | 337.7ms | 2330.5ms |
| string/startsWith-endsWith | 360.0ms | 2062.0ms | 362.6ms | 2286.7ms |
| array/push-pop | 248.8ms | 398.4ms | 299.4ms | 552.8ms |
| array/sort-i32 | 276.4ms | 499.8ms | 270.3ms | 598.3ms |
| array/map-filter | 265.4ms | 514.6ms | 281.1ms | 612.1ms |
| array/reduce | 293.7ms | 408.4ms | 281.5ms | 549.0ms |
| array/indexOf | 254.6ms | 419.1ms | 279.8ms | 563.1ms |
| array/slice | 249.8ms | 441.2ms | 323.3ms | 583.1ms |
| array/reverse | 253.9ms | 430.0ms | 253.7ms | 573.8ms |
| array/forEach | 248.2ms | 393.6ms | 302.2ms | 550.4ms |
| array/find | 276.5ms | 1847.5ms | 285.9ms | 2015.1ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 457.6ms | 2344.0ms | 456.6ms | 2455.0ms |
| mixed/text-search | 312.3ms | 2130.3ms | 433.1ms | 2402.7ms |
| mixed/fibonacci | 72.90ms | 439.4ms | 70.29ms | 510.5ms |
| mixed/matrix-multiply | 326.1ms | 530.4ms | 336.4ms | 622.3ms |
| mixed/sieve | 318.1ms | 509.8ms | 319.6ms | 634.3ms |
