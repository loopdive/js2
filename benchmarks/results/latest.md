# js2wasm Benchmark Results

Date: 2026-12-28
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.032ms | 0.134ms | 0.031ms | FAILED | linear-memory |
| string/concat-long | 0.003ms | 0.004ms | 0.003ms | FAILED | js |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | FAILED | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.008ms | FAILED | gc-native |
| string/split | 0.278ms | 0.330ms | 0.281ms | FAILED | js |
| string/replace | 0.066ms | 0.047ms | 0.052ms | FAILED | gc-native |
| string/case-convert | 0.042ms | 0.062ms | 0.070ms | FAILED | js |
| string/substring | 0.079ms | 0.051ms | 0.069ms | FAILED | gc-native |
| string/trim | 0.112ms | 0.191ms | 0.237ms | FAILED | js |
| string/startsWith-endsWith | 0.390ms | 0.205ms | 0.163ms | FAILED | linear-memory |
| array/push-pop | 1.13ms | 0.385ms | 0.375ms | FAILED | linear-memory |
| array/sort-i32 | 0.487ms | 0.530ms | 0.532ms | FAILED | js |
| array/map-filter | 0.108ms | 0.070ms | 0.064ms | FAILED | linear-memory |
| array/reduce | 1.07ms | 0.363ms | 0.254ms | FAILED | linear-memory |
| array/indexOf | 4.21ms | 4.81ms | 4.63ms | FAILED | js |
| array/slice | 0.018ms | 0.039ms | 0.006ms | FAILED | linear-memory |
| array/reverse | 5.32ms | 2.95ms | 4.04ms | FAILED | gc-native |
| array/forEach | 0.067ms | 0.015ms | 0.025ms | FAILED | gc-native |
| array/find | 0.226ms | 0.359ms | 0.300ms | FAILED | js |
| dom/create-elements | 0.043ms | 1.18ms | 1.16ms | — | js |
| dom/set-attributes | 0.106ms | 3.85ms | 5.61ms | — | js |
| dom/read-attributes | 0.056ms | 1.88ms | 3.77ms | — | js |
| dom/modify-text | 0.039ms | 1.25ms | 1.18ms | — | js |
| mixed/csv-parse | 0.686ms | 0.609ms | 0.524ms | FAILED | linear-memory |
| mixed/text-search | 0.331ms | 0.511ms | 0.366ms | FAILED | js |
| mixed/fibonacci | 0.107ms | 0.123ms | 0.122ms | 0.086ms | native |
| mixed/matrix-multiply | 0.149ms | 0.067ms | 0.057ms | FAILED | linear-memory |
| mixed/sieve | 1.34ms | 0.617ms | 0.445ms | FAILED | linear-memory |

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
| string/concat-short | 10000 | 3.25 | 13.44 | 3.13 | — |
| string/concat-long | 1000 | 2.96 | 3.72 | 3.02 | — |
| string/indexOf | 1000 | 12.32 | 6.89 | 7.68 | — |
| string/includes | 1000 | 12.25 | 6.94 | 7.79 | — |
| string/split | 10000 | 27.77 | 32.95 | 28.07 | — |
| string/replace | 1000 | 65.51 | 47.46 | 51.80 | — |
| string/case-convert | 2000 | 21.20 | 30.98 | 34.85 | — |
| string/substring | 10000 | 7.92 | 5.12 | 6.88 | — |
| string/trim | 10000 | 11.18 | 19.11 | 23.73 | — |
| string/startsWith-endsWith | 20000 | 19.49 | 10.23 | 8.14 | — |
| array/map-filter | 30000 | 3.60 | 2.34 | 2.13 | — |
| array/indexOf | 1000 | 4211.89 | 4812.37 | 4626.98 | — |
| dom/create-elements | 2000 | 21.71 | 587.93 | 582.28 | — |
| dom/set-attributes | 6000 | 17.69 | 642.24 | 934.66 | — |
| dom/read-attributes | 3000 | 18.54 | 625.83 | 1256.67 | — |
| dom/modify-text | 2000 | 19.34 | 627.48 | 587.51 | — |
| mixed/csv-parse | 11000 | 62.35 | 55.36 | 47.63 | — |
| mixed/text-search | 40000 | 8.27 | 12.78 | 9.15 | — |
| mixed/fibonacci | 10000 | 10.71 | 12.25 | 12.23 | 8.62 |
| mixed/matrix-multiply | 125000 | 1.19 | 0.54 | 0.46 | — |
| mixed/sieve | 200000 | 6.68 | 3.08 | 2.22 | — |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.14x slower | 1.04x faster | — |
| string/concat-long | 1.26x slower | 1.02x slower | — |
| string/indexOf | 1.79x faster | 1.60x faster | — |
| string/includes | 1.76x faster | 1.57x faster | — |
| string/split | 1.19x slower | 1.01x slower | — |
| string/replace | 1.38x faster | 1.26x faster | — |
| string/case-convert | 1.46x slower | 1.64x slower | — |
| string/substring | 1.55x faster | 1.15x faster | — |
| string/trim | 1.71x slower | 2.12x slower | — |
| string/startsWith-endsWith | 1.90x faster | 2.40x faster | — |
| array/push-pop | 2.93x faster | 3.01x faster | — |
| array/sort-i32 | 1.09x slower | 1.09x slower | — |
| array/map-filter | 1.54x faster | 1.69x faster | — |
| array/reduce | 2.96x faster | 4.22x faster | — |
| array/indexOf | 1.14x slower | 1.10x slower | — |
| array/slice | 2.18x slower | 3.08x faster | — |
| array/reverse | 1.80x faster | 1.32x faster | — |
| array/forEach | 4.37x faster | 2.67x faster | — |
| array/find | 1.59x slower | 1.33x slower | — |
| dom/create-elements | 27.08x slower | 26.82x slower | — |
| dom/set-attributes | 36.30x slower | 52.83x slower | — |
| dom/read-attributes | 33.76x slower | 67.78x slower | — |
| dom/modify-text | 32.44x slower | 30.37x slower | — |
| mixed/csv-parse | 1.13x faster | 1.31x faster | — |
| mixed/text-search | 1.55x slower | 1.11x slower | — |
| mixed/fibonacci | 1.14x slower | 1.14x slower | 1.24x faster |
| mixed/matrix-multiply | 2.23x faster | 2.60x faster | — |
| mixed/sieve | 2.17x faster | 3.00x faster | — |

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
| dom/create-elements | 199.3KB | 263.9KB | — |
| dom/set-attributes | 200.5KB | 265.5KB | — |
| dom/read-attributes | 205.8KB | 271.2KB | — |
| dom/modify-text | 203.2KB | 268.2KB | — |
| mixed/csv-parse | 63.0KB | 92.7KB | — |
| mixed/text-search | 51.7KB | 78.7KB | — |
| mixed/fibonacci | 383B | 418B | 30.6KB |
| mixed/matrix-multiply | 947B | 4.1KB | — |
| mixed/sieve | 453B | 3.7KB | — |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 294.6ms | 70.87ms | 96.54ms | 58.61ms | — | — |
| string/concat-long | 166.9ms | 37.09ms | 133.1ms | 68.22ms | — | — |
| string/indexOf | 102.6ms | 34.41ms | 115.7ms | 65.39ms | — | — |
| string/includes | 88.93ms | 27.56ms | 99.71ms | 74.85ms | — | — |
| string/split | 365.5ms | 6322.7ms | 319.6ms | 1577.0ms | — | — |
| string/replace | 316.5ms | 1487.4ms | 309.7ms | 1563.1ms | — | — |
| string/case-convert | 187.2ms | 1470.2ms | 202.8ms | 1484.7ms | — | — |
| string/substring | 96.70ms | 25.44ms | 102.3ms | 66.60ms | — | — |
| string/trim | 178.2ms | 6845.9ms | 195.2ms | 1563.9ms | — | — |
| string/startsWith-endsWith | 196.5ms | 1547.3ms | 206.7ms | 1521.5ms | — | — |
| array/push-pop | 37.23ms | 18.55ms | 26.29ms | 14.73ms | — | — |
| array/sort-i32 | 53.67ms | 18.84ms | 43.03ms | 25.23ms | — | — |
| array/map-filter | 51.13ms | 21.81ms | 40.54ms | 23.74ms | — | — |
| array/reduce | 33.73ms | 19.98ms | 29.39ms | 20.33ms | — | — |
| array/indexOf | 41.80ms | 14.40ms | 34.42ms | 18.71ms | — | — |
| array/slice | 33.97ms | 16.67ms | 35.49ms | 48.80ms | — | — |
| array/reverse | 32.02ms | 16.15ms | 36.93ms | 20.63ms | — | — |
| array/forEach | 35.46ms | 14.16ms | 31.73ms | 16.74ms | — | — |
| array/find | 44.64ms | 93.71ms | 49.97ms | 122.8ms | — | — |
| dom/create-elements | 2294.2ms | 679.2ms | 1897.6ms | 6600.4ms | — | — |
| dom/set-attributes | 2163.4ms | 692.4ms | 1804.3ms | 3502.0ms | — | — |
| dom/read-attributes | 1861.8ms | 705.9ms | 1715.7ms | 2079.5ms | — | — |
| dom/modify-text | 1784.9ms | 696.7ms | 1660.9ms | 2035.1ms | — | — |
| mixed/csv-parse | 350.6ms | 11247.5ms | 358.1ms | 7353.6ms | — | — |
| mixed/text-search | 255.7ms | 7359.9ms | 329.5ms | 7315.9ms | — | — |
| mixed/fibonacci | 63.85ms | 20.12ms | 53.61ms | 19.01ms | 53.79ms | 19.78ms |
| mixed/matrix-multiply | 62.45ms | 23.93ms | 55.86ms | 52.49ms | — | — |
| mixed/sieve | 57.51ms | 31.10ms | 57.01ms | 58.88ms | — | — |
