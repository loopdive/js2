# js2wasm Benchmark Results

Date: 2026-12-28
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.041ms | 0.178ms | 0.053ms | 0.031ms | native |
| string/concat-long | 0.004ms | 0.005ms | 0.006ms | 0.003ms | native |
| string/indexOf | 0.018ms | 0.008ms | 0.012ms | 0.011ms | gc-native |
| string/includes | 0.018ms | 0.009ms | 0.012ms | 0.011ms | gc-native |
| string/split | 0.444ms | 0.420ms | 0.377ms | 0.285ms | native |
| string/replace | 0.108ms | 0.069ms | 0.087ms | 0.054ms | native |
| string/case-convert | 0.057ms | 0.083ms | 0.100ms | 0.088ms | js |
| string/substring | 0.099ms | 0.071ms | 0.084ms | 0.055ms | native |
| string/trim | 0.160ms | 0.223ms | 0.254ms | 0.133ms | native |
| string/startsWith-endsWith | 0.431ms | 0.243ms | 0.228ms | 0.120ms | native |
| array/push-pop | 1.45ms | 0.470ms | 0.088ms | 0.089ms | linear-memory |
| array/sort-i32 | 0.718ms | 0.614ms | 0.561ms | 0.519ms | native |
| array/map-filter | 0.144ms | 0.086ms | 0.060ms | 0.044ms | native |
| array/reduce | 2.06ms | 0.521ms | 0.203ms | 0.203ms | linear-memory |
| array/indexOf | 4.83ms | 5.54ms | 4.50ms | 4.66ms | linear-memory |
| array/slice | 0.040ms | 0.035ms | 0.006ms | 0.005ms | native |
| array/reverse | 8.47ms | 3.70ms | 5.38ms | 5.78ms | gc-native |
| array/forEach | 0.075ms | 0.025ms | 0.020ms | 0.020ms | native |
| array/find | 0.265ms | 0.401ms | 0.253ms | 0.226ms | native |
| dom/create-elements | 0.054ms | 2.03ms | 2.31ms | — | js |
| dom/set-attributes | 0.127ms | 6.66ms | 6.67ms | — | js |
| dom/read-attributes | 0.067ms | 3.21ms | 3.39ms | — | js |
| dom/modify-text | 0.051ms | 2.16ms | 2.01ms | — | js |
| mixed/csv-parse | 0.455ms | 0.586ms | 0.592ms | 0.467ms | js |
| mixed/text-search | 0.390ms | 0.408ms | 0.511ms | 0.294ms | native |
| mixed/fibonacci | 0.134ms | 0.033ms | 0.033ms | 0.033ms | gc-native |
| mixed/matrix-multiply | 0.206ms | 0.088ms | 0.065ms | 0.059ms | native |
| mixed/sieve | 1.69ms | 0.794ms | 0.578ms | 0.424ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 4.11 | 17.79 | 5.32 | 3.10 |
| string/concat-long | 1000 | 4.34 | 5.23 | 5.65 | 2.89 |
| string/indexOf | 1000 | 17.99 | 8.46 | 12.06 | 10.91 |
| string/includes | 1000 | 17.99 | 8.60 | 12.05 | 11.41 |
| string/split | 10000 | 44.44 | 42.01 | 37.74 | 28.45 |
| string/replace | 1000 | 108.33 | 69.07 | 86.74 | 54.22 |
| string/case-convert | 2000 | 28.44 | 41.29 | 50.01 | 44.18 |
| string/substring | 10000 | 9.87 | 7.13 | 8.39 | 5.47 |
| string/trim | 10000 | 16.04 | 22.27 | 25.43 | 13.26 |
| string/startsWith-endsWith | 20000 | 21.57 | 12.16 | 11.41 | 6.01 |
| array/map-filter | 30000 | 4.82 | 2.87 | 2.00 | 1.48 |
| array/indexOf | 1000 | 4830.46 | 5541.19 | 4502.95 | 4660.47 |
| dom/create-elements | 2000 | 26.77 | 1015.92 | 1154.83 | — |
| dom/set-attributes | 6000 | 21.11 | 1110.33 | 1111.73 | — |
| dom/read-attributes | 3000 | 22.49 | 1070.08 | 1129.98 | — |
| dom/modify-text | 2000 | 25.52 | 1081.21 | 1003.37 | — |
| mixed/csv-parse | 11000 | 41.36 | 53.31 | 53.86 | 42.48 |
| mixed/text-search | 40000 | 9.75 | 10.20 | 12.78 | 7.36 |
| mixed/fibonacci | 10000 | 13.37 | 3.27 | 3.30 | 3.34 |
| mixed/matrix-multiply | 125000 | 1.65 | 0.70 | 0.52 | 0.47 |
| mixed/sieve | 200000 | 8.46 | 3.97 | 2.89 | 2.12 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.33x slower | 1.29x slower | 1.33x faster |
| string/concat-long | 1.20x slower | 1.30x slower | 1.51x faster |
| string/indexOf | 2.13x faster | 1.49x faster | 1.65x faster |
| string/includes | 2.09x faster | 1.49x faster | 1.58x faster |
| string/split | 1.06x faster | 1.18x faster | 1.56x faster |
| string/replace | 1.57x faster | 1.25x faster | 2.00x faster |
| string/case-convert | 1.45x slower | 1.76x slower | 1.55x slower |
| string/substring | 1.38x faster | 1.18x faster | 1.80x faster |
| string/trim | 1.39x slower | 1.59x slower | 1.21x faster |
| string/startsWith-endsWith | 1.77x faster | 1.89x faster | 3.59x faster |
| array/push-pop | 3.09x faster | 16.52x faster | 16.28x faster |
| array/sort-i32 | 1.17x faster | 1.28x faster | 1.39x faster |
| array/map-filter | 1.68x faster | 2.41x faster | 3.25x faster |
| array/reduce | 3.95x faster | 10.13x faster | 10.13x faster |
| array/indexOf | 1.15x slower | 1.07x faster | 1.04x faster |
| array/slice | 1.12x faster | 6.39x faster | 7.48x faster |
| array/reverse | 2.29x faster | 1.57x faster | 1.46x faster |
| array/forEach | 3.08x faster | 3.75x faster | 3.76x faster |
| array/find | 1.51x slower | 1.05x faster | 1.17x faster |
| dom/create-elements | 37.95x slower | 43.14x slower | — |
| dom/set-attributes | 52.60x slower | 52.66x slower | — |
| dom/read-attributes | 47.58x slower | 50.24x slower | — |
| dom/modify-text | 42.36x slower | 39.31x slower | — |
| mixed/csv-parse | 1.29x slower | 1.30x slower | 1.03x slower |
| mixed/text-search | 1.05x slower | 1.31x slower | 1.33x faster |
| mixed/fibonacci | 4.08x faster | 4.05x faster | 4.00x faster |
| mixed/matrix-multiply | 2.34x faster | 3.16x faster | 3.50x faster |
| mixed/sieve | 2.13x faster | 2.93x faster | 3.99x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.6KB | 38.7KB |
| string/concat-long | 1.3KB | 9.2KB | 42.7KB |
| string/indexOf | 593B | 6.7KB | 38.7KB |
| string/includes | 602B | 6.7KB | 38.7KB |
| string/split | 50.0KB | 103.4KB | 150.7KB |
| string/replace | 49.6KB | 88.2KB | 134.7KB |
| string/case-convert | 50.9KB | 94.2KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.1KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.2KB | 114.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 34.6KB |
| array/map-filter | 625B | 1.4KB | 30.6KB |
| array/reduce | 154B | 481B | 30.6KB |
| array/indexOf | 220B | 559B | 30.6KB |
| array/slice | 222B | 3.8KB | 34.7KB |
| array/reverse | 216B | 572B | 30.6KB |
| array/forEach | 154B | 480B | 30.6KB |
| array/find | 4.1KB | 1.1KB | 38.6KB |
| dom/create-elements | 198.0KB | 263.1KB | — |
| dom/set-attributes | 199.2KB | 264.7KB | — |
| dom/read-attributes | 202.6KB | 268.7KB | — |
| dom/modify-text | 200.7KB | 266.3KB | — |
| mixed/csv-parse | 61.7KB | 136.7KB | 186.7KB |
| mixed/text-search | 50.6KB | 102.1KB | 146.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 428.3ms | 104.9ms | 130.0ms | 603.2ms | 103.8ms | 78.27ms |
| string/concat-long | 227.8ms | 51.28ms | 190.4ms | 342.8ms | 161.1ms | 86.03ms |
| string/indexOf | 141.5ms | 39.75ms | 147.0ms | 297.7ms | 154.5ms | 85.63ms |
| string/includes | 132.0ms | 41.26ms | 125.6ms | 289.7ms | 128.6ms | 84.83ms |
| string/split | 517.1ms | 4205.1ms | 447.5ms | 2088.1ms | 489.8ms | 6427.4ms |
| string/replace | 405.8ms | 1811.3ms | 438.8ms | 1967.7ms | 470.5ms | 3491.4ms |
| string/case-convert | 274.2ms | 3659.3ms | 297.0ms | 1869.4ms | 290.1ms | 6472.3ms |
| string/substring | 100.1ms | 30.71ms | 122.6ms | 249.5ms | 110.7ms | 74.68ms |
| string/trim | 212.9ms | 1858.2ms | 239.3ms | 1687.0ms | 251.5ms | 6206.2ms |
| string/startsWith-endsWith | 223.2ms | 1868.0ms | 265.9ms | 1728.5ms | 246.1ms | 1860.4ms |
| array/push-pop | 38.59ms | 25.29ms | 31.01ms | 84.53ms | 30.87ms | 23.34ms |
| array/sort-i32 | 65.94ms | 24.25ms | 53.77ms | 118.6ms | 47.60ms | 31.94ms |
| array/map-filter | 61.15ms | 26.16ms | 58.60ms | 110.3ms | 50.25ms | 28.08ms |
| array/reduce | 36.04ms | 25.23ms | 33.60ms | 80.92ms | 34.37ms | 22.11ms |
| array/indexOf | 44.21ms | 19.99ms | 40.39ms | 88.44ms | 39.79ms | 22.67ms |
| array/slice | 41.05ms | 20.65ms | 42.26ms | 189.1ms | 39.14ms | 52.96ms |
| array/reverse | 40.87ms | 22.87ms | 32.63ms | 87.71ms | 35.03ms | 22.18ms |
| array/forEach | 36.97ms | 19.01ms | 36.41ms | 81.67ms | 38.48ms | 19.83ms |
| array/find | 55.27ms | 118.9ms | 52.90ms | 337.8ms | 58.10ms | 158.8ms |
| dom/create-elements | 3696.5ms | 952.6ms | 3079.7ms | 2652.9ms | — | — |
| dom/set-attributes | 2998.9ms | 968.3ms | 2796.8ms | 7262.3ms | — | — |
| dom/read-attributes | 2858.2ms | 964.1ms | 2735.5ms | 4502.5ms | — | — |
| dom/modify-text | 2613.0ms | 952.0ms | 2551.2ms | 4261.2ms | — | — |
| mixed/csv-parse | 492.4ms | 3738.7ms | 505.2ms | 2424.1ms | 464.1ms | 1888.8ms |
| mixed/text-search | 309.0ms | 6390.5ms | 368.6ms | 1847.0ms | 349.8ms | 3663.1ms |
| mixed/fibonacci | 86.49ms | 18.97ms | 85.51ms | 73.61ms | 77.88ms | 17.17ms |
| mixed/matrix-multiply | 82.06ms | 28.90ms | 68.93ms | 250.3ms | 62.40ms | 62.23ms |
| mixed/sieve | 74.53ms | 45.49ms | 68.74ms | 254.9ms | 76.90ms | 62.75ms |
