# js2wasm Benchmark Results

Date: 2027-01-01
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.032ms | 0.135ms | 0.047ms | 0.027ms | native |
| string/concat-long | 0.004ms | 0.004ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.015ms | 0.007ms | 0.010ms | 0.007ms | native |
| string/includes | 0.015ms | 0.007ms | 0.009ms | 0.008ms | gc-native |
| string/split | 0.328ms | 0.275ms | 0.287ms | 0.202ms | native |
| string/replace | 0.077ms | 0.045ms | 0.065ms | 0.038ms | native |
| string/case-convert | 0.045ms | 0.062ms | 0.073ms | 0.071ms | js |
| string/substring | 0.082ms | 0.058ms | 0.074ms | 0.050ms | native |
| string/trim | 0.134ms | 0.126ms | 0.174ms | 0.097ms | native |
| string/startsWith-endsWith | 0.321ms | 0.163ms | 0.106ms | 0.060ms | native |
| array/push-pop | 1.41ms | 0.483ms | 0.063ms | 0.063ms | linear-memory |
| array/sort-i32 | 0.656ms | 0.596ms | 0.525ms | 0.460ms | native |
| array/map-filter | 0.110ms | 0.057ms | 0.043ms | 0.031ms | native |
| array/reduce | 1.37ms | 0.502ms | 0.145ms | 0.145ms | native |
| array/indexOf | 3.47ms | 4.38ms | 3.09ms | 2.76ms | native |
| array/slice | 0.033ms | 0.015ms | 0.008ms | 0.007ms | native |
| array/reverse | 6.86ms | 2.92ms | 3.80ms | 4.38ms | gc-native |
| array/forEach | 0.044ms | 0.017ms | 0.014ms | 0.014ms | native |
| array/find | 0.214ms | 0.300ms | 0.181ms | 0.183ms | linear-memory |
| dom/create-elements | 0.032ms | 0.030ms | 0.030ms | — | linear-memory |
| dom/set-attributes | 0.089ms | 0.082ms | 0.081ms | — | linear-memory |
| dom/read-attributes | 0.050ms | 0.048ms | 0.048ms | — | linear-memory |
| dom/modify-text | 0.025ms | 0.027ms | 0.026ms | — | js |
| mixed/csv-parse | 0.364ms | 0.489ms | 0.460ms | 0.335ms | native |
| mixed/text-search | 0.313ms | 0.255ms | 0.328ms | 0.154ms | native |
| mixed/fibonacci | 0.097ms | 0.030ms | 0.030ms | 0.030ms | gc-native |
| mixed/matrix-multiply | 0.150ms | 0.055ms | 0.040ms | 0.037ms | native |
| mixed/sieve | 1.49ms | 0.661ms | 0.498ms | 0.205ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.18 | 13.48 | 4.68 | 2.74 |
| string/concat-long | 1000 | 3.80 | 3.51 | 4.52 | 2.57 |
| string/indexOf | 1000 | 14.79 | 7.39 | 9.68 | 7.09 |
| string/includes | 1000 | 14.55 | 7.47 | 9.10 | 7.82 |
| string/split | 10000 | 32.77 | 27.54 | 28.66 | 20.18 |
| string/replace | 1000 | 76.77 | 45.34 | 64.55 | 37.94 |
| string/case-convert | 2000 | 22.59 | 30.76 | 36.68 | 35.52 |
| string/substring | 10000 | 8.16 | 5.78 | 7.41 | 4.96 |
| string/trim | 10000 | 13.44 | 12.56 | 17.40 | 9.67 |
| string/startsWith-endsWith | 20000 | 16.06 | 8.17 | 5.28 | 3.02 |
| array/map-filter | 30000 | 3.67 | 1.89 | 1.44 | 1.03 |
| array/indexOf | 1000 | 3466.91 | 4382.57 | 3093.47 | 2759.71 |
| dom/create-elements | 2000 | 16.09 | 15.13 | 15.10 | — |
| dom/set-attributes | 6000 | 14.90 | 13.60 | 13.53 | — |
| dom/read-attributes | 3000 | 16.65 | 15.97 | 15.90 | — |
| dom/modify-text | 2000 | 12.46 | 13.68 | 12.78 | — |
| mixed/csv-parse | 11000 | 33.13 | 44.50 | 41.78 | 30.48 |
| mixed/text-search | 40000 | 7.81 | 6.39 | 8.19 | 3.85 |
| mixed/fibonacci | 10000 | 9.72 | 3.00 | 3.00 | 3.00 |
| mixed/matrix-multiply | 125000 | 1.20 | 0.44 | 0.32 | 0.30 |
| mixed/sieve | 200000 | 7.43 | 3.30 | 2.49 | 1.02 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.24x slower | 1.47x slower | 1.16x faster |
| string/concat-long | 1.08x faster | 1.19x slower | 1.48x faster |
| string/indexOf | 2.00x faster | 1.53x faster | 2.09x faster |
| string/includes | 1.95x faster | 1.60x faster | 1.86x faster |
| string/split | 1.19x faster | 1.14x faster | 1.62x faster |
| string/replace | 1.69x faster | 1.19x faster | 2.02x faster |
| string/case-convert | 1.36x slower | 1.62x slower | 1.57x slower |
| string/substring | 1.41x faster | 1.10x faster | 1.64x faster |
| string/trim | 1.07x faster | 1.29x slower | 1.39x faster |
| string/startsWith-endsWith | 1.97x faster | 3.04x faster | 5.32x faster |
| array/push-pop | 2.91x faster | 22.46x faster | 22.20x faster |
| array/sort-i32 | 1.10x faster | 1.25x faster | 1.42x faster |
| array/map-filter | 1.94x faster | 2.56x faster | 3.56x faster |
| array/reduce | 2.72x faster | 9.40x faster | 9.43x faster |
| array/indexOf | 1.26x slower | 1.12x faster | 1.26x faster |
| array/slice | 2.19x faster | 4.07x faster | 4.50x faster |
| array/reverse | 2.35x faster | 1.81x faster | 1.57x faster |
| array/forEach | 2.63x faster | 3.07x faster | 3.08x faster |
| array/find | 1.40x slower | 1.18x faster | 1.17x faster |
| dom/create-elements | 1.06x faster | 1.07x faster | — |
| dom/set-attributes | 1.10x faster | 1.10x faster | — |
| dom/read-attributes | 1.04x faster | 1.05x faster | — |
| dom/modify-text | 1.10x slower | 1.03x slower | — |
| mixed/csv-parse | 1.34x slower | 1.26x slower | 1.09x faster |
| mixed/text-search | 1.22x faster | 1.05x slower | 2.03x faster |
| mixed/fibonacci | 3.24x faster | 3.24x faster | 3.24x faster |
| mixed/matrix-multiply | 2.74x faster | 3.72x faster | 3.99x faster |
| mixed/sieve | 2.25x faster | 2.98x faster | 7.27x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.2KB | 42.8KB |
| string/concat-long | 1.3KB | 10.6KB | 46.8KB |
| string/indexOf | 593B | 6.2KB | 42.7KB |
| string/includes | 602B | 6.2KB | 42.7KB |
| string/split | 48.1KB | 103.3KB | 162.8KB |
| string/replace | 47.7KB | 88.5KB | 138.8KB |
| string/case-convert | 50.1KB | 93.8KB | 134.8KB |
| string/substring | 616B | 6.8KB | 42.8KB |
| string/trim | 38.6KB | 76.6KB | 118.8KB |
| string/startsWith-endsWith | 39.9KB | 77.6KB | 122.8KB |
| array/push-pop | 161B | 537B | 38.7KB |
| array/sort-i32 | 629B | 1.6KB | 42.7KB |
| array/map-filter | 625B | 1.6KB | 38.7KB |
| array/reduce | 154B | 604B | 38.7KB |
| array/indexOf | 220B | 686B | 38.7KB |
| array/slice | 222B | 4.6KB | 42.8KB |
| array/reverse | 216B | 699B | 38.7KB |
| array/forEach | 154B | 603B | 38.7KB |
| array/find | 4.1KB | 1.2KB | 46.7KB |
| dom/create-elements | 6.4KB | 207B | — |
| dom/set-attributes | 6.7KB | 455B | — |
| dom/read-attributes | 6.5KB | 336B | — |
| dom/modify-text | 6.4KB | 177B | — |
| mixed/csv-parse | 56.0KB | 127.1KB | 210.8KB |
| mixed/text-search | 45.6KB | 92.3KB | 150.8KB |
| mixed/fibonacci | 92B | 90B | 38.7KB |
| mixed/matrix-multiply | 941B | 6.2KB | 50.8KB |
| mixed/sieve | 447B | 5.5KB | 46.8KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 353.0ms | 94.72ms | 122.3ms | 1871.5ms | 96.89ms | 60.36ms |
| string/concat-long | 195.2ms | 49.86ms | 162.7ms | 372.2ms | 146.5ms | 78.72ms |
| string/indexOf | 118.0ms | 40.31ms | 135.5ms | 428.6ms | 138.8ms | 73.42ms |
| string/includes | 100.6ms | 36.41ms | 104.3ms | 264.4ms | 109.2ms | 68.58ms |
| string/split | 449.2ms | 8667.4ms | 501.0ms | 1774.9ms | 419.9ms | 8671.2ms |
| string/replace | 377.6ms | 3538.7ms | 464.7ms | 1699.3ms | 383.3ms | 9030.5ms |
| string/case-convert | 260.7ms | 3723.3ms | 310.8ms | 1582.7ms | 276.6ms | 8952.0ms |
| string/substring | 115.7ms | 36.36ms | 118.4ms | 253.3ms | 110.2ms | 65.84ms |
| string/trim | 218.0ms | 3466.2ms | 286.6ms | 1478.0ms | 289.2ms | 9097.0ms |
| string/startsWith-endsWith | 233.0ms | 3333.7ms | 276.4ms | 1535.6ms | 289.7ms | 14508.0ms |
| array/push-pop | 37.24ms | 28.04ms | 28.57ms | 103.9ms | 26.62ms | 22.87ms |
| array/sort-i32 | 64.35ms | 28.71ms | 52.21ms | 130.6ms | 49.30ms | 29.64ms |
| array/map-filter | 54.58ms | 29.87ms | 48.59ms | 121.4ms | 43.97ms | 31.16ms |
| array/reduce | 36.14ms | 30.02ms | 33.02ms | 104.0ms | 41.35ms | 23.89ms |
| array/indexOf | 39.20ms | 22.41ms | 36.59ms | 104.7ms | 39.34ms | 25.31ms |
| array/slice | 34.94ms | 24.78ms | 39.12ms | 211.8ms | 39.78ms | 51.41ms |
| array/reverse | 32.46ms | 23.79ms | 37.81ms | 107.0ms | 32.51ms | 25.19ms |
| array/forEach | 36.84ms | 21.42ms | 31.00ms | 118.9ms | 41.41ms | 24.31ms |
| array/find | 54.75ms | 111.4ms | 57.35ms | 284.9ms | 54.26ms | 137.0ms |
| dom/create-elements | 470.9ms | 2982.1ms | 126.6ms | 42.10ms | — | — |
| dom/set-attributes | 406.3ms | 1411.0ms | 119.1ms | 21.58ms | — | — |
| dom/read-attributes | 122.4ms | 3532.5ms | 121.9ms | 24.04ms | — | — |
| dom/modify-text | 95.74ms | 3445.0ms | 109.5ms | 23.13ms | — | — |
| mixed/csv-parse | 455.3ms | 1614.0ms | 540.7ms | 1989.8ms | 489.3ms | 14149.8ms |
| mixed/text-search | 322.4ms | 3511.3ms | 395.5ms | 1449.8ms | 399.1ms | 9225.8ms |
| mixed/fibonacci | 92.40ms | 22.59ms | 71.76ms | 93.85ms | 62.45ms | 19.99ms |
| mixed/matrix-multiply | 78.21ms | 30.78ms | 71.85ms | 262.5ms | 59.86ms | 57.09ms |
| mixed/sieve | 66.37ms | 37.91ms | 71.79ms | 260.1ms | 68.55ms | 61.40ms |
