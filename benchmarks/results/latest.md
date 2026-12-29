# js2wasm Benchmark Results

Date: 2026-12-29
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Native | Winner |
|---|---|---|---|---|---|
| string/concat-short | 0.029ms | 0.134ms | 0.036ms | 0.029ms | native |
| string/concat-long | 0.003ms | 0.004ms | 0.004ms | 0.002ms | native |
| string/indexOf | 0.012ms | 0.007ms | 0.008ms | 0.008ms | gc-native |
| string/includes | 0.012ms | 0.007ms | 0.008ms | 0.008ms | gc-native |
| string/split | 0.278ms | 0.243ms | 0.249ms | 0.181ms | native |
| string/replace | 0.065ms | 0.049ms | 0.053ms | 0.031ms | native |
| string/case-convert | 0.041ms | 0.062ms | 0.069ms | 0.066ms | js |
| string/substring | 0.078ms | 0.051ms | 0.059ms | 0.040ms | native |
| string/trim | 0.111ms | 0.189ms | 0.178ms | 0.099ms | native |
| string/startsWith-endsWith | 0.389ms | 0.204ms | 0.151ms | 0.078ms | native |
| array/push-pop | 1.14ms | 0.377ms | 0.071ms | 0.069ms | native |
| array/sort-i32 | 0.489ms | 0.535ms | 0.512ms | 0.454ms | native |
| array/map-filter | 0.108ms | 0.070ms | 0.046ms | 0.035ms | native |
| array/reduce | 1.10ms | 0.374ms | 0.122ms | 0.121ms | native |
| array/indexOf | 4.21ms | 4.81ms | 4.15ms | 4.28ms | linear-memory |
| array/slice | 0.023ms | 0.039ms | 0.004ms | 0.004ms | native |
| array/reverse | 5.36ms | 2.95ms | 3.50ms | 3.94ms | gc-native |
| array/forEach | 0.046ms | 0.017ms | 0.012ms | 0.012ms | native |
| array/find | 0.228ms | 0.361ms | 0.227ms | 0.171ms | native |
| dom/create-elements | 0.054ms | 0.054ms | 0.054ms | — | gc-native |
| dom/set-attributes | 0.104ms | 0.082ms | 0.081ms | — | linear-memory |
| dom/read-attributes | 0.059ms | 0.058ms | 0.057ms | — | linear-memory |
| dom/modify-text | 0.049ms | 0.051ms | 0.052ms | — | js |
| mixed/csv-parse | 0.309ms | 0.555ms | 0.396ms | 0.320ms | js |
| mixed/text-search | 0.319ms | 0.328ms | 0.366ms | 0.202ms | native |
| mixed/fibonacci | 0.107ms | 0.029ms | 0.029ms | 0.030ms | linear-memory |
| mixed/matrix-multiply | 0.147ms | 0.066ms | 0.047ms | 0.037ms | native |
| mixed/sieve | 1.29ms | 0.874ms | 0.478ms | 0.350ms | native |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear | Native |
|---|---|---|---|---|---|
| string/concat-short | 10000 | 2.94 | 13.37 | 3.65 | 2.90 |
| string/concat-long | 1000 | 2.78 | 3.79 | 3.62 | 2.40 |
| string/indexOf | 1000 | 12.24 | 6.85 | 8.11 | 7.54 |
| string/includes | 1000 | 12.30 | 7.01 | 8.26 | 8.30 |
| string/split | 10000 | 27.83 | 24.34 | 24.94 | 18.15 |
| string/replace | 1000 | 64.84 | 48.91 | 53.00 | 31.22 |
| string/case-convert | 2000 | 20.58 | 30.90 | 34.27 | 32.95 |
| string/substring | 10000 | 7.77 | 5.13 | 5.93 | 4.01 |
| string/trim | 10000 | 11.07 | 18.87 | 17.81 | 9.88 |
| string/startsWith-endsWith | 20000 | 19.44 | 10.20 | 7.55 | 3.92 |
| array/map-filter | 30000 | 3.59 | 2.34 | 1.52 | 1.16 |
| array/indexOf | 1000 | 4205.58 | 4810.34 | 4146.33 | 4280.37 |
| dom/create-elements | 2000 | 27.03 | 26.90 | 26.99 | — |
| dom/set-attributes | 6000 | 17.34 | 13.72 | 13.52 | — |
| dom/read-attributes | 3000 | 19.58 | 19.18 | 19.14 | — |
| dom/modify-text | 2000 | 24.37 | 25.27 | 26.21 | — |
| mixed/csv-parse | 11000 | 28.13 | 50.45 | 35.97 | 29.06 |
| mixed/text-search | 40000 | 7.97 | 8.20 | 9.14 | 5.06 |
| mixed/fibonacci | 10000 | 10.66 | 2.87 | 2.86 | 3.02 |
| mixed/matrix-multiply | 125000 | 1.18 | 0.53 | 0.38 | 0.30 |
| mixed/sieve | 200000 | 6.43 | 4.37 | 2.39 | 1.75 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 4.55x slower | 1.24x slower | 1.01x faster |
| string/concat-long | 1.36x slower | 1.30x slower | 1.16x faster |
| string/indexOf | 1.79x faster | 1.51x faster | 1.62x faster |
| string/includes | 1.75x faster | 1.49x faster | 1.48x faster |
| string/split | 1.14x faster | 1.12x faster | 1.53x faster |
| string/replace | 1.33x faster | 1.22x faster | 2.08x faster |
| string/case-convert | 1.50x slower | 1.67x slower | 1.60x slower |
| string/substring | 1.51x faster | 1.31x faster | 1.94x faster |
| string/trim | 1.70x slower | 1.61x slower | 1.12x faster |
| string/startsWith-endsWith | 1.91x faster | 2.57x faster | 4.95x faster |
| array/push-pop | 3.03x faster | 16.07x faster | 16.60x faster |
| array/sort-i32 | 1.09x slower | 1.05x slower | 1.08x faster |
| array/map-filter | 1.53x faster | 2.36x faster | 3.08x faster |
| array/reduce | 2.95x faster | 9.01x faster | 9.14x faster |
| array/indexOf | 1.14x slower | 1.01x faster | 1.02x slower |
| array/slice | 1.73x slower | 5.18x faster | 5.84x faster |
| array/reverse | 1.82x faster | 1.53x faster | 1.36x faster |
| array/forEach | 2.65x faster | 3.83x faster | 3.89x faster |
| array/find | 1.59x slower | 1.00x faster | 1.33x faster |
| dom/create-elements | 1.00x faster | 1.00x faster | — |
| dom/set-attributes | 1.26x faster | 1.28x faster | — |
| dom/read-attributes | 1.02x faster | 1.02x faster | — |
| dom/modify-text | 1.04x slower | 1.08x slower | — |
| mixed/csv-parse | 1.79x slower | 1.28x slower | 1.03x slower |
| mixed/text-search | 1.03x slower | 1.15x slower | 1.58x faster |
| mixed/fibonacci | 3.72x faster | 3.73x faster | 3.52x faster |
| mixed/matrix-multiply | 2.21x faster | 3.11x faster | 3.97x faster |
| mixed/sieve | 1.47x faster | 2.69x faster | 3.67x faster |

## Binary sizes

| Benchmark | GC-native | Linear | Native |
|---|---|---|---|
| string/concat-short | 1.6KB | 7.8KB | 38.7KB |
| string/concat-long | 1.3KB | 9.5KB | 42.7KB |
| string/indexOf | 593B | 7.0KB | 38.7KB |
| string/includes | 602B | 7.0KB | 38.7KB |
| string/split | 50.0KB | 104.4KB | 150.7KB |
| string/replace | 49.6KB | 88.6KB | 134.7KB |
| string/case-convert | 50.9KB | 94.5KB | 130.7KB |
| string/substring | 438B | 6.3KB | 38.7KB |
| string/trim | 39.4KB | 77.4KB | 114.7KB |
| string/startsWith-endsWith | 40.7KB | 78.5KB | 114.7KB |
| array/push-pop | 161B | 418B | 30.6KB |
| array/sort-i32 | 629B | 1.4KB | 34.6KB |
| array/map-filter | 625B | 1.4KB | 30.6KB |
| array/reduce | 154B | 481B | 30.6KB |
| array/indexOf | 220B | 559B | 30.6KB |
| array/slice | 222B | 3.8KB | 34.7KB |
| array/reverse | 216B | 572B | 30.6KB |
| array/forEach | 154B | 480B | 30.6KB |
| array/find | 4.1KB | 1.1KB | 38.6KB |
| dom/create-elements | 6.6KB | 207B | — |
| dom/set-attributes | 6.8KB | 455B | — |
| dom/read-attributes | 6.7KB | 336B | — |
| dom/modify-text | 6.5KB | 177B | — |
| mixed/csv-parse | 58.2KB | 129.5KB | 178.7KB |
| mixed/text-search | 47.1KB | 95.9KB | 138.7KB |
| mixed/fibonacci | 92B | 90B | 30.6KB |
| mixed/matrix-multiply | 947B | 5.4KB | 38.7KB |
| mixed/sieve | 453B | 4.9KB | 38.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt | Native compile | Native wasm-opt |
|---|---|---|---|---|---|---|
| string/concat-short | 298.8ms | 82.57ms | 100.5ms | 2682.6ms | 77.29ms | 59.61ms |
| string/concat-long | 164.6ms | 40.33ms | 134.2ms | 276.2ms | 121.6ms | 67.71ms |
| string/indexOf | 105.5ms | 38.10ms | 107.4ms | 240.8ms | 112.4ms | 70.53ms |
| string/includes | 92.66ms | 32.31ms | 97.04ms | 247.4ms | 95.99ms | 66.51ms |
| string/split | 375.0ms | 1583.6ms | 334.0ms | 1590.8ms | 290.0ms | 1597.6ms |
| string/replace | 342.7ms | 6594.0ms | 326.4ms | 1493.0ms | 306.2ms | 2720.7ms |
| string/case-convert | 218.1ms | 6335.1ms | 234.1ms | 1408.6ms | 213.7ms | 12019.3ms |
| string/substring | 95.46ms | 28.57ms | 102.6ms | 198.8ms | 98.09ms | 59.84ms |
| string/trim | 169.4ms | 2755.8ms | 226.6ms | 1270.2ms | 195.8ms | 1537.2ms |
| string/startsWith-endsWith | 192.1ms | 5928.2ms | 219.4ms | 1298.7ms | 202.5ms | 7215.7ms |
| array/push-pop | 38.54ms | 20.73ms | 27.89ms | 75.50ms | 27.20ms | 20.81ms |
| array/sort-i32 | 57.00ms | 22.30ms | 48.55ms | 93.30ms | 42.34ms | 27.48ms |
| array/map-filter | 50.04ms | 23.42ms | 50.18ms | 92.27ms | 45.47ms | 25.12ms |
| array/reduce | 32.74ms | 22.09ms | 31.85ms | 73.05ms | 31.79ms | 18.66ms |
| array/indexOf | 41.72ms | 16.99ms | 34.10ms | 71.53ms | 33.92ms | 20.68ms |
| array/slice | 34.06ms | 20.32ms | 37.31ms | 151.9ms | 40.25ms | 42.13ms |
| array/reverse | 30.89ms | 19.25ms | 37.19ms | 79.07ms | 32.06ms | 19.64ms |
| array/forEach | 34.29ms | 17.39ms | 31.99ms | 75.40ms | 32.74ms | 18.82ms |
| array/find | 50.13ms | 93.43ms | 47.25ms | 271.1ms | 51.55ms | 121.9ms |
| dom/create-elements | 246.4ms | 2232.3ms | 115.8ms | 16.54ms | — | — |
| dom/set-attributes | 275.9ms | 2615.2ms | 90.48ms | 16.06ms | — | — |
| dom/read-attributes | 89.50ms | 1413.0ms | 97.39ms | 17.90ms | — | — |
| dom/modify-text | 85.32ms | 1316.8ms | 86.91ms | 15.21ms | — | — |
| mixed/csv-parse | 356.7ms | 2825.9ms | 364.9ms | 1747.9ms | 341.1ms | 1517.0ms |
| mixed/text-search | 238.0ms | 1511.9ms | 266.5ms | 1293.4ms | 264.7ms | 2806.8ms |
| mixed/fibonacci | 68.47ms | 15.73ms | 57.19ms | 62.06ms | 56.86ms | 14.76ms |
| mixed/matrix-multiply | 64.83ms | 24.30ms | 58.69ms | 204.8ms | 57.08ms | 59.15ms |
| mixed/sieve | 57.96ms | 31.92ms | 67.79ms | 200.4ms | 71.79ms | 56.33ms |
