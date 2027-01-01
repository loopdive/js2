# js2wasm Benchmark Results

Date: 2027-01-01
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.034ms | 0.169ms | 0.055ms | 0.029ms | native |
| string/concat-long | 0.004ms | 0.004ms | 0.006ms | 0.003ms | native |
| string/indexOf | 0.019ms | 0.009ms | 0.012ms | 0.009ms | native |
| string/includes | 0.019ms | 0.009ms | 0.011ms | 0.010ms | gc-native |
| string/split | 0.423ms | 0.281ms | 0.345ms | 0.233ms | native |
| string/replace | 0.102ms | 0.057ms | 0.075ms | 0.046ms | native |
| string/case-convert | 0.055ms | 0.074ms | 0.089ms | 0.076ms | js |
| string/substring | 0.098ms | 0.055ms | 0.089ms | 0.057ms | gc-native |
| string/trim | 0.169ms | 0.147ms | 0.199ms | 0.129ms | native |
| string/startsWith-endsWith | 0.403ms | 0.199ms | 0.142ms | 0.095ms | native |
| array/push-pop | 1.45ms | 0.508ms | 0.079ms | 0.079ms | native |
| array/sort-i32 | 0.797ms | 0.690ms | 0.608ms | 0.571ms | native |
| array/map-filter | 0.131ms | 0.072ms | 0.053ms | 0.039ms | native |
| array/reduce | 2.25ms | 0.536ms | 0.174ms | 0.173ms | native |
| array/indexOf | 3.94ms | 5.08ms | 3.52ms | 3.35ms | native |
| array/slice | 0.025ms | 0.028ms | 0.011ms | 0.010ms | native |
| array/reverse | 7.83ms | 3.34ms | 5.07ms | 5.31ms | gc-native |
| array/forEach | 0.048ms | 0.021ms | 0.017ms | 0.017ms | native |
| array/find | 0.253ms | 0.364ms | 0.213ms | 0.209ms | native |
| dom/create-elements | 0.042ms | 0.040ms | 0.040ms | — | gc-native |
| dom/set-attributes | 0.106ms | 0.098ms | 0.098ms | — | gc-native |
| dom/read-attributes | 0.058ms | 0.058ms | 0.058ms | — | gc-native |
| dom/modify-text | 0.029ms | 0.031ms | 0.031ms | — | js |
| mixed/csv-parse | 0.520ms | 0.862ms | 0.604ms | 0.450ms | native |
| mixed/text-search | 0.390ms | 0.312ms | 0.475ms | 0.217ms | native |
| mixed/fibonacci | 0.120ms | 0.034ms | 0.034ms | 0.034ms | linear-memory |
| mixed/matrix-multiply | 0.159ms | 0.066ms | 0.049ms | 0.042ms | native |
| mixed/sieve | 1.62ms | 0.749ms | 0.629ms | 0.299ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 3.42 | 16.95 | 5.47 | 2.86 |
| string/concat-long | 1000 | 3.58 | 4.21 | 5.96 | 3.27 |
| string/indexOf | 1000 | 19.21 | 9.44 | 11.63 | 8.83 |
| string/includes | 1000 | 19.19 | 9.06 | 11.40 | 9.60 |
| string/split | 10000 | 42.30 | 28.13 | 34.48 | 23.28 |
| string/replace | 1000 | 101.76 | 56.77 | 74.58 | 45.65 |
| string/case-convert | 2000 | 27.71 | 37.08 | 44.32 | 38.07 |
| string/substring | 10000 | 9.84 | 5.51 | 8.89 | 5.70 |
| string/trim | 10000 | 16.93 | 14.70 | 19.93 | 12.87 |
| string/startsWith-endsWith | 20000 | 20.17 | 9.96 | 7.09 | 4.77 |
| array/map-filter | 30000 | 4.36 | 2.41 | 1.77 | 1.30 |
| array/indexOf | 1000 | 3942.15 | 5082.17 | 3524.17 | 3348.90 |
| dom/create-elements | 2000 | 21.10 | 19.76 | 20.12 | — |
| dom/set-attributes | 6000 | 17.69 | 16.30 | 16.31 | — |
| dom/read-attributes | 3000 | 19.35 | 19.19 | 19.20 | — |
| dom/modify-text | 2000 | 14.66 | 15.75 | 15.68 | — |
| mixed/csv-parse | 11000 | 47.26 | 78.32 | 54.93 | 40.94 |
| mixed/text-search | 40000 | 9.75 | 7.80 | 11.86 | 5.43 |
| mixed/fibonacci | 10000 | 12.00 | 3.42 | 3.42 | 3.42 |
| mixed/matrix-multiply | 125000 | 1.27 | 0.53 | 0.40 | 0.34 |
| mixed/sieve | 200000 | 8.11 | 3.75 | 3.14 | 1.50 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.96x slower | 1.60x slower | 1.20x faster |
| string/concat-long | 1.17x slower | 1.66x slower | 1.10x faster |
| string/indexOf | 2.03x faster | 1.65x faster | 2.18x faster |
| string/includes | 2.12x faster | 1.68x faster | 2.00x faster |
| string/split | 1.50x faster | 1.23x faster | 1.82x faster |
| string/replace | 1.79x faster | 1.36x faster | 2.23x faster |
| string/case-convert | 1.34x slower | 1.60x slower | 1.37x slower |
| string/substring | 1.79x faster | 1.11x faster | 1.73x faster |
| string/trim | 1.15x faster | 1.18x slower | 1.32x faster |
| string/startsWith-endsWith | 2.02x faster | 2.84x faster | 4.23x faster |
| array/push-pop | 2.85x faster | 18.30x faster | 18.34x faster |
| array/sort-i32 | 1.16x faster | 1.31x faster | 1.40x faster |
| array/map-filter | 1.81x faster | 2.47x faster | 3.36x faster |
| array/reduce | 4.20x faster | 12.94x faster | 13.02x faster |
| array/indexOf | 1.29x slower | 1.12x faster | 1.18x faster |
| array/slice | 1.12x slower | 2.30x faster | 2.51x faster |
| array/reverse | 2.34x faster | 1.54x faster | 1.48x faster |
| array/forEach | 2.31x faster | 2.86x faster | 2.87x faster |
| array/find | 1.44x slower | 1.19x faster | 1.21x faster |
| dom/create-elements | 1.07x faster | 1.05x faster | — |
| dom/set-attributes | 1.09x faster | 1.08x faster | — |
| dom/read-attributes | 1.01x faster | 1.01x faster | — |
| dom/modify-text | 1.07x slower | 1.07x slower | — |
| mixed/csv-parse | 1.66x slower | 1.16x slower | 1.15x faster |
| mixed/text-search | 1.25x faster | 1.22x slower | 1.80x faster |
| mixed/fibonacci | 3.51x faster | 3.51x faster | 3.51x faster |
| mixed/matrix-multiply | 2.40x faster | 3.21x faster | 3.75x faster |
| mixed/sieve | 2.16x faster | 2.58x faster | 5.42x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.5KB | 42.7KB |
| string/concat-long | 1.3KB | 9.6KB | 46.7KB |
| string/indexOf | 593B | 6.0KB | 42.7KB |
| string/includes | 602B | 6.0KB | 42.7KB |
| string/split | 48.1KB | 101.7KB | 162.7KB |
| string/replace | 47.7KB | 85.3KB | 134.7KB |
| string/case-convert | 50.1KB | 90.4KB | 130.7KB |
| string/substring | 438B | 5.7KB | 42.7KB |
| string/trim | 38.6KB | 73.4KB | 114.7KB |
| string/startsWith-endsWith | 39.9KB | 74.3KB | 118.7KB |
| array/push-pop | 161B | 418B | 34.7KB |
| array/sort-i32 | 629B | 1.6KB | 42.7KB |
| array/map-filter | 625B | 1.5KB | 38.7KB |
| array/reduce | 154B | 481B | 38.7KB |
| array/indexOf | 220B | 559B | 38.7KB |
| array/slice | 222B | 4.0KB | 42.7KB |
| array/reverse | 216B | 580B | 38.7KB |
| array/forEach | 154B | 480B | 38.7KB |
| array/find | 4.1KB | 1.1KB | 46.7KB |
| dom/create-elements | 6.5KB | 207B | — |
| dom/set-attributes | 6.7KB | 455B | — |
| dom/read-attributes | 6.6KB | 336B | — |
| dom/modify-text | 6.4KB | 177B | — |
| mixed/csv-parse | 55.7KB | 123.9KB | 206.7KB |
| mixed/text-search | 45.6KB | 90.9KB | 146.7KB |
| mixed/fibonacci | 92B | 90B | 34.7KB |
| mixed/matrix-multiply | 941B | 5.4KB | 46.7KB |
| mixed/sieve | 447B | 5.0KB | 46.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 478.8ms | 109.7ms | 152.1ms | 4523.6ms | 110.6ms | 79.57ms |
| string/concat-long | 265.5ms | 64.16ms | 220.5ms | 443.7ms | 194.5ms | 92.53ms |
| string/indexOf | 157.7ms | 56.79ms | 182.3ms | 352.5ms | 160.6ms | 93.79ms |
| string/includes | 129.3ms | 44.38ms | 199.5ms | 355.2ms | 168.4ms | 94.72ms |
| string/split | 597.0ms | 4908.5ms | 564.6ms | 2260.4ms | 498.7ms | 10625.5ms |
| string/replace | 472.6ms | 4776.3ms | 533.5ms | 2014.8ms | 480.8ms | 4551.8ms |
| string/case-convert | 321.6ms | 7310.2ms | 375.8ms | 2067.7ms | 349.9ms | 4810.3ms |
| string/substring | 117.1ms | 40.93ms | 127.3ms | 269.3ms | 123.7ms | 77.21ms |
| string/trim | 233.1ms | 4194.2ms | 286.5ms | 1737.9ms | 295.1ms | 7194.4ms |
| string/startsWith-endsWith | 292.3ms | 7062.1ms | 352.2ms | 1762.3ms | 311.6ms | 7144.2ms |
| array/push-pop | 47.13ms | 31.97ms | 33.45ms | 112.1ms | 32.32ms | 27.48ms |
| array/sort-i32 | 68.45ms | 30.57ms | 60.74ms | 149.6ms | 48.75ms | 34.88ms |
| array/map-filter | 60.12ms | 33.76ms | 57.05ms | 141.5ms | 69.87ms | 37.49ms |
| array/reduce | 37.79ms | 32.32ms | 35.54ms | 109.4ms | 37.17ms | 26.14ms |
| array/indexOf | 50.78ms | 26.47ms | 39.44ms | 110.4ms | 39.92ms | 28.60ms |
| array/slice | 39.02ms | 29.80ms | 42.80ms | 234.2ms | 54.70ms | 63.04ms |
| array/reverse | 40.59ms | 28.01ms | 38.33ms | 112.3ms | 37.55ms | 30.79ms |
| array/forEach | 41.50ms | 25.40ms | 35.45ms | 105.8ms | 36.92ms | 27.36ms |
| array/find | 62.65ms | 147.2ms | 65.07ms | 343.0ms | 68.36ms | 165.4ms |
| dom/create-elements | 567.5ms | 3946.5ms | 164.6ms | 22.04ms | — | — |
| dom/set-attributes | 446.2ms | 4590.7ms | 135.5ms | 21.49ms | — | — |
| dom/read-attributes | 142.5ms | 4913.4ms | 149.2ms | 22.89ms | — | — |
| dom/modify-text | 115.6ms | 7167.2ms | 128.7ms | 21.90ms | — | — |
| mixed/csv-parse | 553.2ms | 4713.8ms | 649.1ms | 2371.1ms | 598.8ms | 4444.4ms |
| mixed/text-search | 408.7ms | 4719.4ms | 494.2ms | 1805.9ms | 500.8ms | 4780.7ms |
| mixed/fibonacci | 103.6ms | 23.75ms | 92.12ms | 120.2ms | 85.68ms | 22.16ms |
| mixed/matrix-multiply | 88.36ms | 36.47ms | 96.69ms | 294.6ms | 73.24ms | 69.95ms |
| mixed/sieve | 97.33ms | 46.56ms | 88.51ms | 308.2ms | 88.59ms | 69.26ms |
