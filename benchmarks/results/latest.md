# js2wasm Benchmark Results

Date: 2026-12-28
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.035ms | 0.171ms | 0.058ms | 0.030ms | native |
| string/concat-long | 0.003ms | 0.004ms | 0.006ms | 0.003ms | native |
| string/indexOf | 0.019ms | 0.009ms | 0.014ms | 0.012ms | gc-native |
| string/includes | 0.019ms | 0.009ms | 0.014ms | 0.012ms | gc-native |
| string/split | 0.412ms | 0.313ms | 0.423ms | 0.283ms | native |
| string/replace | 0.101ms | 0.061ms | 0.092ms | 0.059ms | native |
| string/case-convert | 0.056ms | 0.076ms | 0.092ms | 0.087ms | js |
| string/substring | 0.099ms | 0.056ms | 0.088ms | 0.063ms | gc-native |
| string/trim | 0.170ms | 0.197ms | 0.231ms | 0.136ms | native |
| string/startsWith-endsWith | 0.403ms | 0.241ms | 0.171ms | 0.112ms | native |
| array/push-pop | 1.55ms | 0.510ms | 0.080ms | 0.078ms | native |
| array/sort-i32 | 0.791ms | 0.690ms | 0.585ms | 0.567ms | native |
| array/map-filter | 0.126ms | 0.072ms | 0.054ms | 0.039ms | native |
| array/reduce | 1.50ms | 0.540ms | 0.175ms | 0.175ms | native |
| array/indexOf | 3.95ms | 5.09ms | 3.53ms | 3.33ms | native |
| array/slice | 0.026ms | 0.028ms | 0.011ms | 0.010ms | native |
| array/reverse | 7.82ms | 3.34ms | 5.07ms | 5.07ms | gc-native |
| array/forEach | 0.049ms | 0.021ms | 0.017ms | 0.017ms | native |
| array/find | 0.261ms | 0.364ms | 0.213ms | 0.205ms | native |
| dom/create-elements | 0.037ms | 2.19ms | 2.32ms | — | js |
| dom/set-attributes | 0.106ms | 7.00ms | 6.72ms | — | js |
| dom/read-attributes | 0.058ms | 3.43ms | 3.52ms | — | js |
| dom/modify-text | 0.030ms | 2.27ms | 2.16ms | — | js |
| mixed/csv-parse | 0.476ms | 0.521ms | 0.659ms | 0.518ms | js |
| mixed/text-search | 0.389ms | 0.357ms | 1.70ms | 0.284ms | native |
| mixed/fibonacci | 0.120ms | 0.034ms | 0.034ms | 0.034ms | linear-memory |
| mixed/matrix-multiply | 0.159ms | 0.066ms | 0.051ms | 0.044ms | native |
| mixed/sieve | 1.75ms | 0.786ms | 0.612ms | 0.291ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.48 | 17.10 | 5.84 | 3.01 |
| string/concat-long | 1000 | 3.48 | 3.84 | 6.19 | 3.27 |
| string/indexOf | 1000 | 19.15 | 9.03 | 13.60 | 11.66 |
| string/includes | 1000 | 19.16 | 9.09 | 13.75 | 12.01 |
| string/split | 10000 | 41.18 | 31.34 | 42.33 | 28.30 |
| string/replace | 1000 | 100.85 | 60.96 | 91.56 | 59.11 |
| string/case-convert | 2000 | 27.77 | 38.20 | 45.89 | 43.47 |
| string/substring | 10000 | 9.86 | 5.61 | 8.77 | 6.32 |
| string/trim | 10000 | 17.00 | 19.70 | 23.13 | 13.56 |
| string/startsWith-endsWith | 20000 | 20.15 | 12.05 | 8.55 | 5.60 |
| array/map-filter | 30000 | 4.21 | 2.41 | 1.79 | 1.29 |
| array/indexOf | 1000 | 3947.39 | 5085.89 | 3525.36 | 3332.37 |
| dom/create-elements | 2000 | 18.55 | 1093.41 | 1157.66 | — |
| dom/set-attributes | 6000 | 17.69 | 1167.36 | 1119.69 | — |
| dom/read-attributes | 3000 | 19.37 | 1144.50 | 1171.75 | — |
| dom/modify-text | 2000 | 14.95 | 1137.34 | 1078.73 | — |
| mixed/csv-parse | 11000 | 43.29 | 47.38 | 59.88 | 47.07 |
| mixed/text-search | 40000 | 9.72 | 8.91 | 42.47 | 7.10 |
| mixed/fibonacci | 10000 | 12.01 | 3.42 | 3.42 | 3.42 |
| mixed/matrix-multiply | 125000 | 1.28 | 0.53 | 0.41 | 0.35 |
| mixed/sieve | 200000 | 8.74 | 3.93 | 3.06 | 1.45 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.91x slower | 1.68x slower | 1.16x faster |
| string/concat-long | 1.10x slower | 1.78x slower | 1.06x faster |
| string/indexOf | 2.12x faster | 1.41x faster | 1.64x faster |
| string/includes | 2.11x faster | 1.39x faster | 1.60x faster |
| string/split | 1.31x faster | 1.03x slower | 1.46x faster |
| string/replace | 1.65x faster | 1.10x faster | 1.71x faster |
| string/case-convert | 1.38x slower | 1.65x slower | 1.57x slower |
| string/substring | 1.76x faster | 1.12x faster | 1.56x faster |
| string/trim | 1.16x slower | 1.36x slower | 1.25x faster |
| string/startsWith-endsWith | 1.67x faster | 2.36x faster | 3.60x faster |
| array/push-pop | 3.04x faster | 19.47x faster | 19.94x faster |
| array/sort-i32 | 1.15x faster | 1.35x faster | 1.40x faster |
| array/map-filter | 1.75x faster | 2.35x faster | 3.26x faster |
| array/reduce | 2.78x faster | 8.56x faster | 8.59x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.18x faster |
| array/slice | 1.09x slower | 2.38x faster | 2.62x faster |
| array/reverse | 2.34x faster | 1.54x faster | 1.54x faster |
| array/forEach | 2.31x faster | 2.92x faster | 2.93x faster |
| array/find | 1.39x slower | 1.23x faster | 1.27x faster |
| dom/create-elements | 58.94x slower | 62.41x slower | — |
| dom/set-attributes | 65.99x slower | 63.30x slower | — |
| dom/read-attributes | 59.09x slower | 60.50x slower | — |
| dom/modify-text | 76.07x slower | 72.15x slower | — |
| mixed/csv-parse | 1.09x slower | 1.38x slower | 1.09x slower |
| mixed/text-search | 1.09x faster | 4.37x slower | 1.37x faster |
| mixed/fibonacci | 3.51x faster | 3.52x faster | 3.51x faster |
| mixed/matrix-multiply | 2.40x faster | 3.10x faster | 3.61x faster |
| mixed/sieve | 2.23x faster | 2.86x faster | 6.01x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.6KB | 38.6KB |
| string/concat-long | 1.3KB | 9.2KB | 42.7KB |
| string/indexOf | 593B | 6.7KB | 38.6KB |
| string/includes | 602B | 6.7KB | 38.6KB |
| string/split | 50.0KB | 103.4KB | 150.7KB |
| string/replace | 49.6KB | 88.2KB | 134.7KB |
| string/case-convert | 50.9KB | 94.2KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.1KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.2KB | 114.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 38.6KB |
| array/map-filter | 625B | 1.4KB | 34.6KB |
| array/reduce | 154B | 481B | 34.6KB |
| array/indexOf | 220B | 559B | 34.6KB |
| array/slice | 222B | 3.8KB | 34.6KB |
| array/reverse | 216B | 572B | 34.6KB |
| array/forEach | 154B | 480B | 34.6KB |
| array/find | 4.1KB | 1.1KB | 42.6KB |
| dom/create-elements | 196.2KB | 260.9KB | — |
| dom/set-attributes | 197.4KB | 262.5KB | — |
| dom/read-attributes | 201.3KB | 267.0KB | — |
| dom/modify-text | 199.4KB | 264.6KB | — |
| mixed/csv-parse | 61.5KB | 123.1KB | 186.7KB |
| mixed/text-search | 50.6KB | 102.1KB | 150.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 42.6KB |
| mixed/sieve | 453B | 4.9KB | 42.6KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 470.1ms | 120.1ms | 143.8ms | 3788.2ms | 121.7ms | 89.65ms |
| string/concat-long | 247.3ms | 56.07ms | 205.7ms | 425.5ms | 188.2ms | 102.1ms |
| string/indexOf | 184.5ms | 45.51ms | 172.5ms | 380.7ms | 179.8ms | 92.60ms |
| string/includes | 132.2ms | 45.21ms | 157.0ms | 371.6ms | 153.6ms | 88.53ms |
| string/split | 600.9ms | 7286.7ms | 550.9ms | 2344.7ms | 521.9ms | 4459.8ms |
| string/replace | 425.2ms | 4264.5ms | 444.9ms | 2208.4ms | 419.3ms | 10644.6ms |
| string/case-convert | 326.0ms | 10699.8ms | 354.4ms | 2095.4ms | 337.9ms | 7148.8ms |
| string/substring | 118.0ms | 38.53ms | 139.0ms | 320.3ms | 123.2ms | 84.17ms |
| string/trim | 225.1ms | 4197.9ms | 258.7ms | 1898.7ms | 263.5ms | 7136.4ms |
| string/startsWith-endsWith | 243.3ms | 10576.4ms | 281.3ms | 1948.4ms | 266.2ms | 4363.5ms |
| array/push-pop | 39.52ms | 30.10ms | 32.63ms | 135.4ms | 34.62ms | 27.42ms |
| array/sort-i32 | 72.83ms | 34.13ms | 58.42ms | 176.3ms | 49.23ms | 34.28ms |
| array/map-filter | 62.38ms | 38.47ms | 52.29ms | 164.4ms | 56.35ms | 36.45ms |
| array/reduce | 40.34ms | 32.21ms | 34.98ms | 137.1ms | 37.29ms | 26.71ms |
| array/indexOf | 50.47ms | 26.52ms | 40.81ms | 141.4ms | 39.78ms | 27.22ms |
| array/slice | 44.34ms | 30.71ms | 40.96ms | 260.3ms | 43.02ms | 66.50ms |
| array/reverse | 35.74ms | 26.36ms | 40.34ms | 146.2ms | 33.44ms | 30.89ms |
| array/forEach | 37.69ms | 25.01ms | 36.70ms | 136.3ms | 38.98ms | 28.42ms |
| array/find | 117.2ms | 132.3ms | 112.2ms | 438.1ms | 96.10ms | 182.6ms |
| dom/create-elements | 4358.1ms | 978.6ms | 3351.1ms | 8040.5ms | — | — |
| dom/set-attributes | 3281.5ms | 985.6ms | 2851.6ms | 4948.3ms | — | — |
| dom/read-attributes | 3020.8ms | 988.4ms | 3079.4ms | 8201.7ms | — | — |
| dom/modify-text | 2880.8ms | 993.6ms | 2744.2ms | 4949.0ms | — | — |
| mixed/csv-parse | 539.6ms | 4699.2ms | 567.1ms | 2334.0ms | 546.6ms | 2554.8ms |
| mixed/text-search | 427.3ms | 4348.8ms | 449.8ms | 2124.5ms | 490.8ms | 7298.4ms |
| mixed/fibonacci | 106.6ms | 26.10ms | 86.68ms | 138.0ms | 74.21ms | 22.02ms |
| mixed/matrix-multiply | 93.49ms | 37.36ms | 80.28ms | 354.4ms | 77.51ms | 71.37ms |
| mixed/sieve | 108.8ms | 48.11ms | 97.25ms | 341.6ms | 96.55ms | 72.59ms |
