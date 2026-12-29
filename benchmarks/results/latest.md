# js2wasm Benchmark Results

Date: 2026-12-29
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.024ms | 0.133ms | 0.044ms | 0.025ms | js |
| string/concat-long | 0.003ms | 0.003ms | 0.005ms | 0.003ms | native |
| string/indexOf | 0.015ms | 0.007ms | 0.011ms | 0.009ms | gc-native |
| string/includes | 0.015ms | 0.007ms | 0.011ms | 0.010ms | gc-native |
| string/split | 0.330ms | 0.260ms | 0.313ms | 0.224ms | native |
| string/replace | 0.074ms | 0.049ms | 0.071ms | 0.049ms | native |
| string/case-convert | 0.045ms | 0.063ms | 0.076ms | 0.071ms | js |
| string/substring | 0.081ms | 0.046ms | 0.071ms | 0.053ms | gc-native |
| string/trim | 0.135ms | 0.172ms | 0.193ms | 0.109ms | native |
| string/startsWith-endsWith | 0.321ms | 0.200ms | 0.142ms | 0.090ms | native |
| array/push-pop | 1.43ms | 0.485ms | 0.063ms | 0.063ms | native |
| array/sort-i32 | 0.658ms | 0.599ms | 0.527ms | 0.463ms | native |
| array/map-filter | 0.110ms | 0.056ms | 0.043ms | 0.032ms | native |
| array/reduce | 1.97ms | 0.499ms | 0.145ms | 0.145ms | native |
| array/indexOf | 3.46ms | 4.38ms | 3.09ms | 2.77ms | native |
| array/slice | 0.034ms | 0.015ms | 0.008ms | 0.007ms | native |
| array/reverse | 6.86ms | 2.91ms | 3.78ms | 4.37ms | gc-native |
| array/forEach | 0.044ms | 0.017ms | 0.014ms | 0.014ms | native |
| array/find | 0.214ms | 0.300ms | 0.181ms | 0.181ms | linear-memory |
| dom/create-elements | 0.032ms | 0.037ms | 0.036ms | — | js |
| dom/set-attributes | 0.090ms | 0.082ms | 0.082ms | — | gc-native |
| dom/read-attributes | 0.052ms | 0.048ms | 0.050ms | — | gc-native |
| dom/modify-text | 0.024ms | 0.025ms | 0.026ms | — | js |
| mixed/csv-parse | 0.365ms | 0.441ms | 0.492ms | 0.393ms | js |
| mixed/text-search | 0.313ms | 0.300ms | 0.387ms | 0.236ms | native |
| mixed/fibonacci | 0.098ms | 0.030ms | 0.030ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.150ms | 0.055ms | 0.041ms | 0.038ms | native |
| mixed/sieve | 1.48ms | 0.654ms | 1.07ms | 0.225ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.38 | 13.27 | 4.40 | 2.48 |
| string/concat-long | 1000 | 3.36 | 3.34 | 4.88 | 2.67 |
| string/indexOf | 1000 | 14.81 | 7.35 | 11.12 | 9.42 |
| string/includes | 1000 | 14.59 | 7.48 | 11.09 | 9.95 |
| string/split | 10000 | 32.98 | 25.96 | 31.31 | 22.44 |
| string/replace | 1000 | 74.13 | 48.51 | 70.89 | 48.51 |
| string/case-convert | 2000 | 22.56 | 31.71 | 38.18 | 35.59 |
| string/substring | 10000 | 8.11 | 4.65 | 7.05 | 5.25 |
| string/trim | 10000 | 13.53 | 17.19 | 19.29 | 10.86 |
| string/startsWith-endsWith | 20000 | 16.03 | 10.01 | 7.08 | 4.51 |
| array/map-filter | 30000 | 3.66 | 1.87 | 1.45 | 1.07 |
| array/indexOf | 1000 | 3463.71 | 4381.95 | 3091.22 | 2768.26 |
| dom/create-elements | 2000 | 16.15 | 18.67 | 17.79 | — |
| dom/set-attributes | 6000 | 14.95 | 13.62 | 13.63 | — |
| dom/read-attributes | 3000 | 17.23 | 16.11 | 16.53 | — |
| dom/modify-text | 2000 | 12.01 | 12.60 | 12.83 | — |
| mixed/csv-parse | 11000 | 33.20 | 40.10 | 44.74 | 35.72 |
| mixed/text-search | 40000 | 7.82 | 7.51 | 9.68 | 5.90 |
| mixed/fibonacci | 10000 | 9.78 | 3.00 | 3.00 | 3.00 |
| mixed/matrix-multiply | 125000 | 1.20 | 0.44 | 0.33 | 0.30 |
| mixed/sieve | 200000 | 7.38 | 3.27 | 5.33 | 1.13 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 5.58x slower | 1.85x slower | 1.04x slower |
| string/concat-long | 1.01x faster | 1.45x slower | 1.26x faster |
| string/indexOf | 2.02x faster | 1.33x faster | 1.57x faster |
| string/includes | 1.95x faster | 1.32x faster | 1.47x faster |
| string/split | 1.27x faster | 1.05x faster | 1.47x faster |
| string/replace | 1.53x faster | 1.05x faster | 1.53x faster |
| string/case-convert | 1.41x slower | 1.69x slower | 1.58x slower |
| string/substring | 1.75x faster | 1.15x faster | 1.54x faster |
| string/trim | 1.27x slower | 1.43x slower | 1.25x faster |
| string/startsWith-endsWith | 1.60x faster | 2.26x faster | 3.55x faster |
| array/push-pop | 2.95x faster | 22.57x faster | 22.70x faster |
| array/sort-i32 | 1.10x faster | 1.25x faster | 1.42x faster |
| array/map-filter | 1.95x faster | 2.53x faster | 3.44x faster |
| array/reduce | 3.94x faster | 13.60x faster | 13.60x faster |
| array/indexOf | 1.27x slower | 1.12x faster | 1.25x faster |
| array/slice | 2.26x faster | 4.17x faster | 4.60x faster |
| array/reverse | 2.35x faster | 1.82x faster | 1.57x faster |
| array/forEach | 2.63x faster | 3.06x faster | 3.06x faster |
| array/find | 1.40x slower | 1.18x faster | 1.18x faster |
| dom/create-elements | 1.16x slower | 1.10x slower | — |
| dom/set-attributes | 1.10x faster | 1.10x faster | — |
| dom/read-attributes | 1.07x faster | 1.04x faster | — |
| dom/modify-text | 1.05x slower | 1.07x slower | — |
| mixed/csv-parse | 1.21x slower | 1.35x slower | 1.08x slower |
| mixed/text-search | 1.04x faster | 1.24x slower | 1.32x faster |
| mixed/fibonacci | 3.26x faster | 3.26x faster | 3.26x faster |
| mixed/matrix-multiply | 2.75x faster | 3.63x faster | 3.96x faster |
| mixed/sieve | 2.26x faster | 1.38x faster | 6.55x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.6KB | 38.7KB |
| string/concat-long | 1.3KB | 9.2KB | 42.7KB |
| string/indexOf | 593B | 6.7KB | 38.7KB |
| string/includes | 602B | 6.7KB | 38.7KB |
| string/split | 50.0KB | 104.0KB | 150.7KB |
| string/replace | 49.6KB | 88.2KB | 130.7KB |
| string/case-convert | 50.9KB | 94.2KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.1KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.2KB | 114.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 38.6KB |
| array/map-filter | 625B | 1.4KB | 34.6KB |
| array/reduce | 154B | 481B | 34.6KB |
| array/indexOf | 220B | 559B | 34.6KB |
| array/slice | 222B | 3.8KB | 34.7KB |
| array/reverse | 216B | 572B | 34.6KB |
| array/forEach | 154B | 480B | 34.6KB |
| array/find | 4.1KB | 1.1KB | 42.6KB |
| dom/create-elements | 6.6KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.7KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 58.2KB | 129.2KB | 174.7KB |
| mixed/text-search | 47.1KB | 95.5KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 42.7KB |
| mixed/sieve | 453B | 4.9KB | 42.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 361.0ms | 96.56ms | 116.1ms | 1180.7ms | 84.97ms | 69.14ms |
| string/concat-long | 186.2ms | 42.82ms | 155.0ms | 304.5ms | 140.5ms | 80.07ms |
| string/indexOf | 112.5ms | 42.56ms | 119.5ms | 270.5ms | 129.2ms | 78.29ms |
| string/includes | 102.6ms | 36.98ms | 104.2ms | 263.1ms | 108.0ms | 73.33ms |
| string/split | 422.8ms | 14832.9ms | 433.7ms | 1767.3ms | 356.8ms | 3191.3ms |
| string/replace | 328.3ms | 14043.6ms | 340.0ms | 1629.3ms | 311.8ms | 1607.6ms |
| string/case-convert | 227.8ms | 4337.9ms | 225.9ms | 1549.5ms | 228.0ms | 11214.3ms |
| string/substring | 108.0ms | 33.42ms | 128.2ms | 226.0ms | 110.3ms | 71.71ms |
| string/trim | 229.2ms | 8755.9ms | 231.0ms | 1402.8ms | 224.5ms | 1688.8ms |
| string/startsWith-endsWith | 187.7ms | 3559.1ms | 217.1ms | 1423.0ms | 212.1ms | 14513.3ms |
| array/push-pop | 41.30ms | 29.03ms | 28.73ms | 97.71ms | 27.78ms | 21.56ms |
| array/sort-i32 | 65.85ms | 26.08ms | 52.87ms | 123.0ms | 44.94ms | 29.58ms |
| array/map-filter | 56.87ms | 28.36ms | 44.69ms | 113.4ms | 51.34ms | 30.34ms |
| array/reduce | 40.91ms | 27.87ms | 32.14ms | 98.35ms | 32.21ms | 20.64ms |
| array/indexOf | 45.10ms | 23.51ms | 34.96ms | 101.5ms | 34.86ms | 24.00ms |
| array/slice | 36.18ms | 23.36ms | 38.58ms | 181.2ms | 35.90ms | 46.97ms |
| array/reverse | 34.38ms | 23.38ms | 31.57ms | 99.24ms | 39.44ms | 23.55ms |
| array/forEach | 36.14ms | 21.89ms | 31.73ms | 95.11ms | 32.93ms | 21.53ms |
| array/find | 49.35ms | 109.9ms | 53.95ms | 307.9ms | 52.00ms | 135.6ms |
| dom/create-elements | 287.4ms | 1393.9ms | 127.9ms | 19.85ms | — | — |
| dom/set-attributes | 307.5ms | 3553.7ms | 97.61ms | 20.65ms | — | — |
| dom/read-attributes | 110.7ms | 3379.9ms | 109.6ms | 24.01ms | — | — |
| dom/modify-text | 96.65ms | 3331.6ms | 97.86ms | 19.44ms | — | — |
| mixed/csv-parse | 394.1ms | 3742.9ms | 434.8ms | 1899.2ms | 401.5ms | 8759.4ms |
| mixed/text-search | 263.3ms | 3512.3ms | 298.6ms | 1409.6ms | 302.5ms | 3797.3ms |
| mixed/fibonacci | 83.27ms | 21.15ms | 64.63ms | 100.6ms | 56.61ms | 19.34ms |
| mixed/matrix-multiply | 72.79ms | 29.73ms | 64.59ms | 237.6ms | 64.07ms | 56.30ms |
| mixed/sieve | 68.38ms | 42.09ms | 61.99ms | 232.5ms | 82.09ms | 58.55ms |
