# js2wasm Benchmark Results

Date: 2027-01-01
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.054ms | 0.151ms | 0.053ms | 0.035ms | native |
| string/concat-long | 0.005ms | 0.007ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.016ms | 0.008ms | 0.010ms | 0.008ms | native |
| string/includes | 0.016ms | 0.008ms | 0.010ms | 0.009ms | gc-native |
| string/split | 0.382ms | 0.573ms | 0.260ms | 0.194ms | native |
| string/replace | 0.097ms | 0.051ms | 0.065ms | 0.040ms | native |
| string/case-convert | 0.050ms | 0.067ms | 0.079ms | 0.075ms | js |
| string/substring | 0.106ms | 0.072ms | 0.082ms | 0.052ms | native |
| string/trim | 0.153ms | 0.160ms | 0.143ms | 0.114ms | native |
| string/startsWith-endsWith | 0.469ms | 0.191ms | 0.105ms | 0.065ms | native |
| array/push-pop | 1.48ms | 0.505ms | 0.109ms | 0.130ms | linear-memory |
| array/sort-i32 | 0.632ms | 0.661ms | 0.635ms | 0.558ms | native |
| array/map-filter | 0.139ms | 0.089ms | 0.059ms | 0.045ms | native |
| array/reduce | 2.13ms | 0.497ms | 0.174ms | 0.172ms | native |
| array/indexOf | 5.22ms | 6.04ms | 5.19ms | 5.37ms | linear-memory |
| array/slice | 0.041ms | 0.038ms | 0.006ms | 0.005ms | native |
| array/reverse | 8.19ms | 3.69ms | 4.12ms | 4.91ms | gc-native |
| array/forEach | 0.059ms | 0.019ms | 0.017ms | 0.017ms | native |
| array/find | 0.286ms | 0.449ms | 0.284ms | 0.239ms | native |
| dom/create-elements | 0.064ms | 0.065ms | 0.064ms | — | js |
| dom/set-attributes | 0.130ms | 0.098ms | 0.097ms | — | linear-memory |
| dom/read-attributes | 0.070ms | 0.066ms | 0.066ms | — | gc-native |
| dom/modify-text | 0.058ms | 0.059ms | 0.060ms | — | js |
| mixed/csv-parse | 0.402ms | 0.591ms | 0.357ms | 0.289ms | native |
| mixed/text-search | 0.428ms | 0.296ms | 0.360ms | 0.196ms | native |
| mixed/fibonacci | 0.133ms | 0.036ms | 0.036ms | 0.038ms | linear-memory |
| mixed/matrix-multiply | 0.187ms | 0.082ms | 0.060ms | 0.047ms | native |
| mixed/sieve | 1.70ms | 0.786ms | 0.636ms | 0.437ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 5.43 | 15.11 | 5.29 | 3.49 |
| string/concat-long | 1000 | 5.31 | 6.65 | 4.59 | 3.00 |
| string/indexOf | 1000 | 16.11 | 8.16 | 9.67 | 7.81 |
| string/includes | 1000 | 15.97 | 8.43 | 9.53 | 8.61 |
| string/split | 10000 | 38.20 | 57.34 | 25.98 | 19.37 |
| string/replace | 1000 | 96.54 | 50.87 | 65.17 | 39.58 |
| string/case-convert | 2000 | 24.80 | 33.58 | 39.36 | 37.68 |
| string/substring | 10000 | 10.58 | 7.24 | 8.22 | 5.25 |
| string/trim | 10000 | 15.30 | 16.02 | 14.28 | 11.41 |
| string/startsWith-endsWith | 20000 | 23.44 | 9.56 | 5.24 | 3.26 |
| array/map-filter | 30000 | 4.63 | 2.97 | 1.95 | 1.50 |
| array/indexOf | 1000 | 5217.97 | 6042.28 | 5190.38 | 5369.30 |
| dom/create-elements | 2000 | 32.01 | 32.60 | 32.05 | — |
| dom/set-attributes | 6000 | 21.58 | 16.39 | 16.19 | — |
| dom/read-attributes | 3000 | 23.45 | 22.11 | 22.12 | — |
| dom/modify-text | 2000 | 29.20 | 29.53 | 29.86 | — |
| mixed/csv-parse | 11000 | 36.55 | 53.74 | 32.48 | 26.28 |
| mixed/text-search | 40000 | 10.69 | 7.41 | 9.00 | 4.90 |
| mixed/fibonacci | 10000 | 13.35 | 3.59 | 3.58 | 3.77 |
| mixed/matrix-multiply | 125000 | 1.49 | 0.66 | 0.48 | 0.37 |
| mixed/sieve | 200000 | 8.50 | 3.93 | 3.18 | 2.18 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 2.78x slower | 1.03x faster | 1.56x faster |
| string/concat-long | 1.25x slower | 1.16x faster | 1.77x faster |
| string/indexOf | 1.97x faster | 1.66x faster | 2.06x faster |
| string/includes | 1.89x faster | 1.68x faster | 1.85x faster |
| string/split | 1.50x slower | 1.47x faster | 1.97x faster |
| string/replace | 1.90x faster | 1.48x faster | 2.44x faster |
| string/case-convert | 1.35x slower | 1.59x slower | 1.52x slower |
| string/substring | 1.46x faster | 1.29x faster | 2.02x faster |
| string/trim | 1.05x slower | 1.07x faster | 1.34x faster |
| string/startsWith-endsWith | 2.45x faster | 4.47x faster | 7.20x faster |
| array/push-pop | 2.94x faster | 13.62x faster | 11.42x faster |
| array/sort-i32 | 1.05x slower | 1.01x slower | 1.13x faster |
| array/map-filter | 1.56x faster | 2.38x faster | 3.09x faster |
| array/reduce | 4.29x faster | 12.27x faster | 12.37x faster |
| array/indexOf | 1.16x slower | 1.01x faster | 1.03x slower |
| array/slice | 1.08x faster | 6.43x faster | 7.74x faster |
| array/reverse | 2.22x faster | 1.99x faster | 1.67x faster |
| array/forEach | 3.06x faster | 3.49x faster | 3.52x faster |
| array/find | 1.57x slower | 1.01x faster | 1.20x faster |
| dom/create-elements | 1.02x slower | 1.00x slower | — |
| dom/set-attributes | 1.32x faster | 1.33x faster | — |
| dom/read-attributes | 1.06x faster | 1.06x faster | — |
| dom/modify-text | 1.01x slower | 1.02x slower | — |
| mixed/csv-parse | 1.47x slower | 1.13x faster | 1.39x faster |
| mixed/text-search | 1.44x faster | 1.19x faster | 2.18x faster |
| mixed/fibonacci | 3.72x faster | 3.72x faster | 3.54x faster |
| mixed/matrix-multiply | 2.27x faster | 3.13x faster | 4.01x faster |
| mixed/sieve | 2.16x faster | 2.67x faster | 3.89x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.4KB | 42.8KB |
| string/concat-long | 1.3KB | 10.9KB | 46.8KB |
| string/indexOf | 593B | 6.5KB | 42.7KB |
| string/includes | 602B | 6.5KB | 42.7KB |
| string/split | 18.6KB | 54.8KB | 102.8KB |
| string/replace | 14.0KB | 34.9KB | 82.8KB |
| string/case-convert | 22.4KB | 48.7KB | 94.8KB |
| string/substring | 616B | 7.1KB | 42.8KB |
| string/trim | 10.9KB | 32.3KB | 78.8KB |
| string/startsWith-endsWith | 12.1KB | 32.5KB | 78.8KB |
| array/push-pop | 161B | 537B | 34.7KB |
| array/sort-i32 | 4.5KB | 9.7KB | 42.7KB |
| array/map-filter | 625B | 1.6KB | 34.7KB |
| array/reduce | 154B | 604B | 34.7KB |
| array/indexOf | 220B | 686B | 34.7KB |
| array/slice | 222B | 4.8KB | 42.8KB |
| array/reverse | 4.1KB | 8.8KB | 42.7KB |
| array/forEach | 154B | 603B | 34.7KB |
| array/find | 4.1KB | 1.2KB | 42.7KB |
| dom/create-elements | 6.5KB | 207B | — |
| dom/set-attributes | 6.7KB | 455B | — |
| dom/read-attributes | 6.6KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 54.6KB | 123.3KB | 202.8KB |
| mixed/text-search | 42.7KB | 87.1KB | 142.8KB |
| mixed/fibonacci | 92B | 90B | 34.7KB |
| mixed/matrix-multiply | 941B | 6.4KB | 42.8KB |
| mixed/sieve | 447B | 5.7KB | 42.8KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 401.8ms | 105.1ms | 135.4ms | 655.2ms | 101.7ms | 77.41ms |
| string/concat-long | 233.5ms | 51.90ms | 191.4ms | 409.5ms | 178.3ms | 89.45ms |
| string/indexOf | 132.4ms | 44.05ms | 145.7ms | 303.7ms | 155.8ms | 77.12ms |
| string/includes | 118.6ms | 40.86ms | 134.0ms | 310.5ms | 130.6ms | 83.84ms |
| string/split | 339.2ms | 254.4ms | 333.0ms | 1360.0ms | 286.9ms | 2005.5ms |
| string/replace | 234.5ms | 194.6ms | 262.8ms | 854.4ms | 258.5ms | 9435.5ms |
| string/case-convert | 228.0ms | 158.2ms | 245.1ms | 1050.5ms | 246.9ms | 9465.2ms |
| string/substring | 127.3ms | 39.69ms | 130.0ms | 263.5ms | 125.3ms | 75.54ms |
| string/trim | 182.0ms | 154.0ms | 205.0ms | 857.8ms | 230.9ms | 3528.9ms |
| string/startsWith-endsWith | 181.3ms | 158.5ms | 214.8ms | 821.4ms | 204.9ms | 9418.3ms |
| array/push-pop | 60.33ms | 23.89ms | 49.00ms | 87.54ms | 43.28ms | 26.38ms |
| array/sort-i32 | 105.2ms | 132.7ms | 100.9ms | 496.0ms | 93.67ms | 164.9ms |
| array/map-filter | 78.24ms | 29.29ms | 63.43ms | 112.6ms | 63.00ms | 31.15ms |
| array/reduce | 43.89ms | 26.52ms | 44.92ms | 87.99ms | 44.22ms | 22.41ms |
| array/indexOf | 55.82ms | 21.10ms | 46.76ms | 91.40ms | 46.96ms | 23.41ms |
| array/slice | 47.45ms | 22.49ms | 48.20ms | 220.6ms | 48.79ms | 54.48ms |
| array/reverse | 64.90ms | 120.4ms | 74.93ms | 449.5ms | 70.12ms | 161.8ms |
| array/forEach | 42.34ms | 19.53ms | 38.64ms | 88.87ms | 41.09ms | 21.49ms |
| array/find | 65.70ms | 124.8ms | 72.99ms | 301.2ms | 82.11ms | 159.9ms |
| dom/create-elements | 538.3ms | 8911.1ms | 131.9ms | 17.70ms | — | — |
| dom/set-attributes | 428.9ms | 9832.2ms | 153.8ms | 17.63ms | — | — |
| dom/read-attributes | 125.3ms | 3733.7ms | 139.3ms | 18.19ms | — | — |
| dom/modify-text | 106.7ms | 3817.1ms | 123.7ms | 15.45ms | — | — |
| mixed/csv-parse | 557.1ms | 314.3ms | 597.6ms | 2160.7ms | 557.6ms | 9867.0ms |
| mixed/text-search | 334.9ms | 278.6ms | 417.5ms | 1601.9ms | 399.6ms | 4147.7ms |
| mixed/fibonacci | 93.37ms | 17.83ms | 75.76ms | 73.95ms | 76.93ms | 25.92ms |
| mixed/matrix-multiply | 93.76ms | 28.10ms | 88.91ms | 292.0ms | 76.32ms | 78.47ms |
| mixed/sieve | 90.38ms | 38.19ms | 88.03ms | 272.2ms | 82.70ms | 65.16ms |
