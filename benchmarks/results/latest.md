# js2wasm Benchmark Results

Date: 2027-01-02
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.026ms | 0.110ms | 0.032ms | 0.015ms | native |
| string/concat-long | 0.002ms | 0.002ms | 0.003ms | 0.001ms | native |
| string/indexOf | 0.011ms | 0.006ms | 0.006ms | 0.005ms | native |
| string/includes | 0.011ms | 0.006ms | 0.006ms | 0.006ms | native |
| string/split | 0.241ms | 0.206ms | 0.184ms | 0.130ms | native |
| string/replace | 0.055ms | 0.032ms | 0.047ms | 0.026ms | native |
| string/case-convert | 0.035ms | 0.048ms | 0.053ms | 0.047ms | js |
| string/substring | 0.052ms | 0.050ms | 0.048ms | 0.036ms | native |
| string/trim | 0.094ms | 0.092ms | 0.085ms | 0.074ms | native |
| string/startsWith-endsWith | 0.228ms | 0.116ms | 0.071ms | 0.042ms | native |
| array/push-pop | 1.14ms | 0.370ms | 0.040ms | 0.060ms | linear-memory |
| array/sort-i32 | 0.448ms | 0.483ms | 0.454ms | 0.392ms | native |
| array/map-filter | 0.087ms | 0.044ms | 0.034ms | 0.021ms | native |
| array/reduce | 1.57ms | 0.394ms | 0.088ms | 0.088ms | native |
| array/indexOf | 2.70ms | 3.44ms | 2.42ms | 2.39ms | native |
| array/slice | 0.021ms | 0.021ms | 0.005ms | 0.005ms | native |
| array/reverse | 4.76ms | 1.94ms | 2.61ms | 2.78ms | gc-native |
| array/forEach | 0.038ms | 0.011ms | 0.009ms | 0.009ms | linear-memory |
| array/find | 0.166ms | 0.197ms | 0.134ms | 0.124ms | native |
| dom/create-elements | 0.028ms | 0.027ms | 0.029ms | — | gc-native |
| dom/set-attributes | 0.066ms | 0.053ms | 0.057ms | — | gc-native |
| dom/read-attributes | 0.043ms | 0.036ms | 0.034ms | — | linear-memory |
| dom/modify-text | 0.018ms | 0.020ms | 0.020ms | — | js |
| mixed/csv-parse | 0.277ms | 0.256ms | 0.273ms | 0.185ms | native |
| mixed/text-search | 0.204ms | 0.188ms | 0.239ms | 0.126ms | native |
| mixed/fibonacci | 0.062ms | 0.026ms | 0.026ms | 0.025ms | native |
| mixed/matrix-multiply | 0.109ms | 0.041ms | 0.029ms | 0.025ms | native |
| mixed/sieve | 1.19ms | 0.535ms | 0.304ms | 0.156ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.65 | 11.04 | 3.24 | 1.47 |
| string/concat-long | 1000 | 2.29 | 2.04 | 3.13 | 1.48 |
| string/indexOf | 1000 | 10.88 | 5.56 | 6.30 | 5.19 |
| string/includes | 1000 | 10.85 | 5.68 | 6.21 | 5.58 |
| string/split | 10000 | 24.14 | 20.63 | 18.42 | 13.01 |
| string/replace | 1000 | 55.33 | 31.96 | 47.46 | 25.77 |
| string/case-convert | 2000 | 17.35 | 23.90 | 26.65 | 23.39 |
| string/substring | 10000 | 5.20 | 4.96 | 4.79 | 3.57 |
| string/trim | 10000 | 9.42 | 9.17 | 8.54 | 7.42 |
| string/startsWith-endsWith | 20000 | 11.41 | 5.80 | 3.53 | 2.08 |
| array/map-filter | 30000 | 2.91 | 1.46 | 1.13 | 0.70 |
| array/indexOf | 1000 | 2702.89 | 3439.39 | 2420.08 | 2394.54 |
| dom/create-elements | 2000 | 14.10 | 13.63 | 14.36 | — |
| dom/set-attributes | 6000 | 11.03 | 8.86 | 9.49 | — |
| dom/read-attributes | 3000 | 14.34 | 11.99 | 11.43 | — |
| dom/modify-text | 2000 | 9.10 | 9.78 | 9.85 | — |
| mixed/csv-parse | 11000 | 25.18 | 23.25 | 24.78 | 16.86 |
| mixed/text-search | 40000 | 5.10 | 4.69 | 5.97 | 3.15 |
| mixed/fibonacci | 10000 | 6.23 | 2.58 | 2.58 | 2.55 |
| mixed/matrix-multiply | 125000 | 0.87 | 0.33 | 0.23 | 0.20 |
| mixed/sieve | 200000 | 5.96 | 2.67 | 1.52 | 0.78 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.17x slower | 1.22x slower | 1.80x faster |
| string/concat-long | 1.13x faster | 1.36x slower | 1.54x faster |
| string/indexOf | 1.96x faster | 1.73x faster | 2.09x faster |
| string/includes | 1.91x faster | 1.75x faster | 1.95x faster |
| string/split | 1.17x faster | 1.31x faster | 1.85x faster |
| string/replace | 1.73x faster | 1.17x faster | 2.15x faster |
| string/case-convert | 1.38x slower | 1.54x slower | 1.35x slower |
| string/substring | 1.05x faster | 1.08x faster | 1.46x faster |
| string/trim | 1.03x faster | 1.10x faster | 1.27x faster |
| string/startsWith-endsWith | 1.97x faster | 3.23x faster | 5.49x faster |
| array/push-pop | 3.07x faster | 28.23x faster | 18.98x faster |
| array/sort-i32 | 1.08x slower | 1.01x slower | 1.14x faster |
| array/map-filter | 1.99x faster | 2.58x faster | 4.14x faster |
| array/reduce | 3.99x faster | 17.86x faster | 17.95x faster |
| array/indexOf | 1.27x slower | 1.12x faster | 1.13x faster |
| array/slice | 1.02x faster | 3.90x faster | 4.24x faster |
| array/reverse | 2.46x faster | 1.83x faster | 1.71x faster |
| array/forEach | 3.61x faster | 4.38x faster | 4.28x faster |
| array/find | 1.18x slower | 1.24x faster | 1.34x faster |
| dom/create-elements | 1.03x faster | 1.02x slower | — |
| dom/set-attributes | 1.25x faster | 1.16x faster | — |
| dom/read-attributes | 1.20x faster | 1.25x faster | — |
| dom/modify-text | 1.07x slower | 1.08x slower | — |
| mixed/csv-parse | 1.08x faster | 1.02x faster | 1.49x faster |
| mixed/text-search | 1.09x faster | 1.17x slower | 1.62x faster |
| mixed/fibonacci | 2.41x faster | 2.42x faster | 2.44x faster |
| mixed/matrix-multiply | 2.67x faster | 3.75x faster | 4.36x faster |
| mixed/sieve | 2.23x faster | 3.92x faster | 7.64x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 8.1KB | 42.8KB |
| string/concat-long | 1.3KB | 10.9KB | 46.8KB |
| string/indexOf | 593B | 6.5KB | 42.7KB |
| string/includes | 602B | 6.5KB | 42.7KB |
| string/split | 18.4KB | 54.6KB | 102.8KB |
| string/replace | 14.0KB | 34.8KB | 78.8KB |
| string/case-convert | 22.4KB | 48.7KB | 94.8KB |
| string/substring | 616B | 7.1KB | 42.8KB |
| string/trim | 9.1KB | 28.7KB | 74.8KB |
| string/startsWith-endsWith | 12.1KB | 32.5KB | 78.8KB |
| array/push-pop | 161B | 537B | 34.7KB |
| array/sort-i32 | 4.3KB | 9.3KB | 42.7KB |
| array/map-filter | 625B | 1.6KB | 34.7KB |
| array/reduce | 154B | 604B | 34.7KB |
| array/indexOf | 220B | 686B | 34.7KB |
| array/slice | 222B | 4.8KB | 38.8KB |
| array/reverse | 3.9KB | 8.4KB | 38.7KB |
| array/forEach | 154B | 603B | 34.7KB |
| array/find | 3.9KB | 1.2KB | 42.7KB |
| dom/create-elements | 6.5KB | 207B | — |
| dom/set-attributes | 6.7KB | 455B | — |
| dom/read-attributes | 6.6KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 54.4KB | 123.1KB | 198.8KB |
| mixed/text-search | 42.5KB | 86.9KB | 142.8KB |
| mixed/fibonacci | 92B | 90B | 34.7KB |
| mixed/matrix-multiply | 941B | 6.3KB | 42.8KB |
| mixed/sieve | 447B | 5.7KB | 42.8KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 339.6ms | 90.62ms | 102.3ms | 3873.6ms | 80.07ms | 61.63ms |
| string/concat-long | 164.2ms | 44.44ms | 146.3ms | 330.2ms | 133.8ms | 80.10ms |
| string/indexOf | 101.8ms | 36.76ms | 114.5ms | 265.5ms | 125.3ms | 67.51ms |
| string/includes | 90.85ms | 36.84ms | 101.6ms | 249.3ms | 102.2ms | 72.17ms |
| string/split | 231.2ms | 189.6ms | 234.5ms | 1002.6ms | 227.2ms | 8917.1ms |
| string/replace | 183.8ms | 167.0ms | 213.8ms | 667.6ms | 204.1ms | 3069.4ms |
| string/case-convert | 164.9ms | 135.3ms | 179.5ms | 802.4ms | 198.7ms | 8072.7ms |
| string/substring | 85.43ms | 40.27ms | 94.12ms | 225.8ms | 94.46ms | 64.99ms |
| string/trim | 114.4ms | 111.8ms | 142.6ms | 561.7ms | 137.2ms | 8088.8ms |
| string/startsWith-endsWith | 156.9ms | 131.2ms | 184.0ms | 629.4ms | 175.3ms | 8479.3ms |
| array/push-pop | 52.51ms | 28.19ms | 41.12ms | 99.11ms | 39.26ms | 26.81ms |
| array/sort-i32 | 80.25ms | 101.9ms | 80.12ms | 381.7ms | 78.73ms | 129.7ms |
| array/map-filter | 72.53ms | 30.03ms | 57.33ms | 118.1ms | 50.61ms | 28.45ms |
| array/reduce | 41.93ms | 27.67ms | 42.49ms | 103.4ms | 42.28ms | 23.50ms |
| array/indexOf | 45.03ms | 23.70ms | 44.88ms | 105.8ms | 44.48ms | 25.18ms |
| array/slice | 48.11ms | 24.97ms | 50.34ms | 198.5ms | 44.96ms | 48.86ms |
| array/reverse | 56.99ms | 93.10ms | 65.56ms | 355.6ms | 60.02ms | 127.0ms |
| array/forEach | 43.26ms | 23.35ms | 40.26ms | 104.5ms | 45.28ms | 25.84ms |
| array/find | 62.42ms | 98.25ms | 64.10ms | 249.6ms | 67.44ms | 120.8ms |
| dom/create-elements | 430.7ms | 8073.9ms | 110.3ms | 21.09ms | — | — |
| dom/set-attributes | 318.1ms | 3000.7ms | 114.3ms | 22.75ms | — | — |
| dom/read-attributes | 115.4ms | 1252.2ms | 114.2ms | 22.73ms | — | — |
| dom/modify-text | 90.70ms | 13462.3ms | 93.68ms | 20.68ms | — | — |
| mixed/csv-parse | 430.4ms | 239.5ms | 482.5ms | 1684.7ms | 472.4ms | 8692.1ms |
| mixed/text-search | 262.1ms | 202.7ms | 366.9ms | 1196.9ms | 313.3ms | 8727.4ms |
| mixed/fibonacci | 72.90ms | 22.17ms | 61.35ms | 93.12ms | 60.03ms | 19.33ms |
| mixed/matrix-multiply | 81.52ms | 28.85ms | 75.00ms | 244.3ms | 65.48ms | 55.47ms |
| mixed/sieve | 77.41ms | 38.53ms | 73.92ms | 244.5ms | 72.18ms | 57.62ms |
