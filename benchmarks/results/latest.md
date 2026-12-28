# js2wasm Benchmark Results

Date: 2026-12-28
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.019ms | 0.096ms | 0.023ms | FAILED | js |
| string/concat-long | 0.002ms | 0.002ms | 0.003ms | FAILED | gc-native |
| string/indexOf | 0.011ms | 0.006ms | 0.007ms | FAILED | gc-native |
| string/includes | 0.011ms | 0.006ms | 0.007ms | FAILED | gc-native |
| string/split | 1.76ms | 0.247ms | 0.282ms | FAILED | gc-native |
| string/replace | 0.054ms | 0.034ms | 0.040ms | FAILED | gc-native |
| string/case-convert | 0.033ms | 0.048ms | 0.057ms | FAILED | js |
| string/substring | 0.050ms | 0.039ms | 0.057ms | FAILED | gc-native |
| string/trim | 0.093ms | 0.127ms | 0.146ms | FAILED | js |
| string/startsWith-endsWith | 0.213ms | 0.142ms | 0.103ms | FAILED | linear-memory |
| array/push-pop | 1.11ms | 0.355ms | 0.092ms | FAILED | linear-memory |
| array/sort-i32 | 0.405ms | 0.455ms | 0.422ms | FAILED | js |
| array/map-filter | 0.080ms | 0.043ms | 0.035ms | FAILED | linear-memory |
| array/reduce | 1.50ms | 0.382ms | 0.092ms | FAILED | linear-memory |
| array/indexOf | 2.56ms | 3.26ms | 2.90ms | FAILED | js |
| array/slice | 0.019ms | 0.018ms | 0.006ms | FAILED | linear-memory |
| array/reverse | 4.72ms | 1.91ms | 2.78ms | FAILED | gc-native |
| array/forEach | 0.035ms | 0.011ms | 0.010ms | FAILED | linear-memory |
| array/find | 0.158ms | 0.196ms | 0.174ms | FAILED | js |
| dom/create-elements | 0.023ms | 1.37ms | 2.24ms | — | js |
| dom/set-attributes | 0.065ms | 4.13ms | 4.74ms | — | js |
| dom/read-attributes | 0.036ms | 2.04ms | 3.83ms | — | js |
| dom/modify-text | 0.018ms | 1.33ms | 1.31ms | — | js |
| mixed/csv-parse | 0.265ms | 0.405ms | 0.456ms | FAILED | js |
| mixed/text-search | 0.209ms | 0.305ms | 0.281ms | FAILED | js |
| mixed/fibonacci | 0.063ms | 0.096ms | 0.095ms | 0.076ms | js |
| mixed/matrix-multiply | 0.103ms | 0.041ms | 0.035ms | FAILED | linear-memory |
| mixed/sieve | 1.12ms | 0.532ms | 0.275ms | FAILED | linear-memory |

## Failed strategies

| Benchmark | Strategy | Phase | Error |
|-----------|----------|-------|-------|
| string/concat-short | native | setup | garbage collected types (compile for linear memory instead) |
| string/concat-long | native | setup | garbage collected types (compile for linear memory instead) |
| string/indexOf | native | setup | garbage collected types (compile for linear memory instead) |
| string/includes | native | setup | garbage collected types (compile for linear memory instead) |
| string/split | native | setup | garbage collected types (compile for linear memory instead) |
| string/replace | native | setup | garbage collected types (compile for linear memory instead) |
| string/case-convert | native | setup | garbage collected types (compile for linear memory instead) |
| string/substring | native | setup | garbage collected types (compile for linear memory instead) |
| string/trim | native | setup | garbage collected types (compile for linear memory instead) |
| string/startsWith-endsWith | native | setup | garbage collected types (compile for linear memory instead) |
| array/push-pop | native | setup | garbage collected types (compile for linear memory instead) |
| array/sort-i32 | native | setup | garbage collected types (compile for linear memory instead) |
| array/map-filter | native | setup | garbage collected types (compile for linear memory instead) |
| array/reduce | native | setup | garbage collected types (compile for linear memory instead) |
| array/indexOf | native | setup | garbage collected types (compile for linear memory instead) |
| array/slice | native | setup | garbage collected types (compile for linear memory instead) |
| array/reverse | native | setup | garbage collected types (compile for linear memory instead) |
| array/forEach | native | setup | garbage collected types (compile for linear memory instead) |
| array/find | native | setup | garbage collected types (compile for linear memory instead) |
| mixed/csv-parse | native | setup | garbage collected types (compile for linear memory instead) |
| mixed/text-search | native | setup | garbage collected types (compile for linear memory instead) |
| mixed/matrix-multiply | native | setup | garbage collected types (compile for linear memory instead) |
| mixed/sieve | native | setup | garbage collected types (compile for linear memory instead) |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 1.92 | 9.55 | 2.29 | — |
| string/concat-long | 1000 | 2.17 | 1.97 | 2.95 | — |
| string/indexOf | 1000 | 10.71 | 5.50 | 6.60 | — |
| string/includes | 1000 | 10.72 | 5.60 | 6.78 | — |
| string/split | 10000 | 175.51 | 24.66 | 28.21 | — |
| string/replace | 1000 | 54.50 | 34.21 | 40.00 | — |
| string/case-convert | 2000 | 16.71 | 24.08 | 28.64 | — |
| string/substring | 10000 | 5.04 | 3.85 | 5.67 | — |
| string/trim | 10000 | 9.26 | 12.68 | 14.57 | — |
| string/startsWith-endsWith | 20000 | 10.67 | 7.09 | 5.15 | — |
| array/map-filter | 30000 | 2.67 | 1.44 | 1.18 | — |
| array/indexOf | 1000 | 2556.44 | 3256.42 | 2899.17 | — |
| dom/create-elements | 2000 | 11.69 | 686.97 | 1120.35 | — |
| dom/set-attributes | 6000 | 10.83 | 688.32 | 789.63 | — |
| dom/read-attributes | 3000 | 11.94 | 681.27 | 1276.82 | — |
| dom/modify-text | 2000 | 8.80 | 666.76 | 656.03 | — |
| mixed/csv-parse | 11000 | 24.13 | 36.79 | 41.48 | — |
| mixed/text-search | 40000 | 5.22 | 7.63 | 7.02 | — |
| mixed/fibonacci | 10000 | 6.28 | 9.56 | 9.54 | 7.61 |
| mixed/matrix-multiply | 125000 | 0.82 | 0.33 | 0.28 | — |
| mixed/sieve | 200000 | 5.62 | 2.66 | 1.37 | — |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.99x slower | 1.19x slower | — |
| string/concat-long | 1.10x faster | 1.36x slower | — |
| string/indexOf | 1.95x faster | 1.62x faster | — |
| string/includes | 1.91x faster | 1.58x faster | — |
| string/split | 7.12x faster | 6.22x faster | — |
| string/replace | 1.59x faster | 1.36x faster | — |
| string/case-convert | 1.44x slower | 1.71x slower | — |
| string/substring | 1.31x faster | 1.12x slower | — |
| string/trim | 1.37x slower | 1.57x slower | — |
| string/startsWith-endsWith | 1.51x faster | 2.07x faster | — |
| array/push-pop | 3.12x faster | 11.95x faster | — |
| array/sort-i32 | 1.12x slower | 1.04x slower | — |
| array/map-filter | 1.85x faster | 2.26x faster | — |
| array/reduce | 3.93x faster | 16.25x faster | — |
| array/indexOf | 1.27x slower | 1.13x slower | — |
| array/slice | 1.04x faster | 3.48x faster | — |
| array/reverse | 2.48x faster | 1.70x faster | — |
| array/forEach | 3.33x faster | 3.67x faster | — |
| array/find | 1.24x slower | 1.10x slower | — |
| dom/create-elements | 58.77x slower | 95.84x slower | — |
| dom/set-attributes | 63.54x slower | 72.90x slower | — |
| dom/read-attributes | 57.07x slower | 106.96x slower | — |
| dom/modify-text | 75.78x slower | 74.56x slower | — |
| mixed/csv-parse | 1.52x slower | 1.72x slower | — |
| mixed/text-search | 1.46x slower | 1.35x slower | — |
| mixed/fibonacci | 1.52x slower | 1.52x slower | 1.21x slower |
| mixed/matrix-multiply | 2.52x faster | 2.91x faster | — |
| mixed/sieve | 2.11x faster | 4.09x faster | — |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 5.9KB | — |
| string/concat-long | 1.3KB | 13.9KB | — |
| string/indexOf | 593B | 13.4KB | — |
| string/includes | 602B | 13.4KB | — |
| string/split | 51.5KB | 77.5KB | — |
| string/replace | 50.9KB | 77.1KB | — |
| string/case-convert | 48.9KB | 77.6KB | — |
| string/substring | 438B | 13.1KB | — |
| string/trim | 37.4KB | 60.9KB | — |
| string/startsWith-endsWith | 38.7KB | 62.3KB | — |
| array/push-pop | 161B | 467B | — |
| array/sort-i32 | 629B | 1.1KB | — |
| array/map-filter | 625B | 1.1KB | — |
| array/reduce | 154B | 460B | — |
| array/indexOf | 220B | 517B | — |
| array/slice | 222B | 3.1KB | — |
| array/reverse | 216B | 614B | — |
| array/forEach | 154B | 460B | — |
| array/find | 4.1KB | 7.6KB | — |
| dom/create-elements | 200.3KB | 264.8KB | — |
| dom/set-attributes | 201.5KB | 266.4KB | — |
| dom/read-attributes | 206.7KB | 272.0KB | — |
| dom/modify-text | 204.1KB | 268.9KB | — |
| mixed/csv-parse | 63.0KB | 92.7KB | — |
| mixed/text-search | 51.7KB | 78.7KB | — |
| mixed/fibonacci | 383B | 418B | 30.6KB |
| mixed/matrix-multiply | 947B | 4.1KB | — |
| mixed/sieve | 453B | 3.7KB | — |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 247.2ms | 66.72ms | 79.35ms | 57.78ms | — | — |
| string/concat-long | 141.9ms | 38.94ms | 121.9ms | 67.79ms | — | — |
| string/indexOf | 102.0ms | 28.65ms | 102.5ms | 61.30ms | — | — |
| string/includes | 77.21ms | 27.49ms | 88.85ms | 62.33ms | — | — |
| string/split | 319.0ms | 2574.3ms | 279.7ms | 8235.9ms | — | — |
| string/replace | 227.6ms | 3035.2ms | 303.0ms | 8054.0ms | — | — |
| string/case-convert | 162.9ms | 13320.8ms | 198.8ms | 13591.1ms | — | — |
| string/substring | 82.05ms | 24.47ms | 91.37ms | 55.75ms | — | — |
| string/trim | 155.1ms | 8132.5ms | 190.8ms | 1356.5ms | — | — |
| string/startsWith-endsWith | 150.0ms | 8662.0ms | 165.9ms | 1323.5ms | — | — |
| array/push-pop | 29.06ms | 22.30ms | 23.46ms | 18.23ms | — | — |
| array/sort-i32 | 49.93ms | 20.39ms | 43.91ms | 26.08ms | — | — |
| array/map-filter | 47.45ms | 21.45ms | 42.34ms | 21.81ms | — | — |
| array/reduce | 31.59ms | 20.34ms | 29.90ms | 18.19ms | — | — |
| array/indexOf | 36.06ms | 16.42ms | 32.48ms | 18.84ms | — | — |
| array/slice | 32.29ms | 34.57ms | 34.88ms | 45.82ms | — | — |
| array/reverse | 29.23ms | 19.25ms | 29.49ms | 19.98ms | — | — |
| array/forEach | 32.34ms | 16.30ms | 30.42ms | 18.16ms | — | — |
| array/find | 40.82ms | 93.33ms | 44.67ms | 114.2ms | — | — |
| dom/create-elements | 2090.1ms | 610.4ms | 1772.8ms | 3665.1ms | — | — |
| dom/set-attributes | 1866.6ms | 654.5ms | 1613.3ms | 4011.9ms | — | — |
| dom/read-attributes | 1677.6ms | 624.2ms | 1516.1ms | 3545.2ms | — | — |
| dom/modify-text | 1615.7ms | 656.9ms | 1460.5ms | 3795.7ms | — | — |
| mixed/csv-parse | 296.6ms | 14379.7ms | 311.3ms | 3794.6ms | — | — |
| mixed/text-search | 200.9ms | 3897.4ms | 246.7ms | 8982.0ms | — | — |
| mixed/fibonacci | 60.11ms | 22.41ms | 57.30ms | 22.36ms | 44.57ms | 22.91ms |
| mixed/matrix-multiply | 53.23ms | 27.28ms | 50.31ms | 56.93ms | — | — |
| mixed/sieve | 48.93ms | 35.92ms | 51.74ms | 56.78ms | — | — |
