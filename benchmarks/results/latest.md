# js2wasm Benchmark Results

Date: 2026-12-25
Node: v25.7.0
Platform: linux x64
Wasm lanes: Prepared whole-program path (`compilerPath: prepared-ir`, #8054)

## Summary

| Benchmark | JS | GC-native | Linear | Winner |
|-----------|-----|-----------|--------|--------|
| string/concat-short | 0.020ms | 0.026ms | 0.095ms | js |
| string/concat-long | 0.002ms | 0.002ms | 0.011ms | gc-native |
| string/indexOf | 0.011ms | 0.011ms | 0.021ms | gc-native |
| string/includes | 0.011ms | 0.011ms | 0.031ms | js |
| string/split | 0.242ms | 1.02ms | 1.39ms | js |
| string/replace | 0.050ms | 0.054ms | 0.200ms | js |
| string/case-convert | 0.034ms | 0.059ms | 0.065ms | js |
| string/substring | 0.058ms | 0.118ms | 0.136ms | js |
| string/trim | 0.096ms | 0.196ms | 0.511ms | js |
| string/startsWith-endsWith | 0.222ms | 0.204ms | 0.179ms | linear-memory |
| array/push-pop | 1.12ms | 0.402ms | 0.464ms | gc-native |
| array/sort-i32 | 0.427ms | 0.505ms | 0.459ms | js |
| array/map-filter | 0.081ms | 0.043ms | 0.101ms | gc-native |
| array/reduce | 1.54ms | 0.379ms | 0.101ms | linear-memory |
| array/indexOf | 2.65ms | 3.34ms | 3.21ms | js |
| array/slice | 0.018ms | 0.018ms | 0.008ms | linear-memory |
| array/reverse | 4.85ms | 1.92ms | 2.92ms | gc-native |
| array/forEach | 0.059ms | 0.011ms | 0.045ms | gc-native |
| array/find | 0.174ms | 0.200ms | 0.178ms | js |
| dom/create-elements | 0.028ms | PAUSED (#8053) | — | js |
| dom/set-attributes | 0.066ms | PAUSED (#8053) | — | js |
| dom/read-attributes | 0.036ms | PAUSED (#8053) | — | js |
| dom/modify-text | 0.017ms | PAUSED (#8053) | — | js |
| mixed/csv-parse | 0.848ms | 0.780ms | 1.19ms | gc-native |
| mixed/text-search | 0.205ms | 0.463ms | 1.42ms | js |
| mixed/fibonacci | 0.065ms | 0.155ms | 0.162ms | js |
| mixed/matrix-multiply | 0.109ms | 0.041ms | 0.051ms | gc-native |
| mixed/sieve | 1.13ms | 0.531ms | 0.236ms | linear-memory |

## Cost per operation (ns)

| Benchmark | ops/call | JS | GC-native | Linear |
|-----------|----------|-----|-----------|--------|
| string/concat-short | 10000 | 2.02 | 2.58 | 9.53 |
| string/concat-long | 1000 | 2.41 | 2.10 | 10.84 |
| string/indexOf | 1000 | 10.91 | 10.73 | 20.89 |
| string/includes | 1000 | 10.63 | 10.87 | 30.96 |
| string/split | 10000 | 24.15 | 102.38 | 138.72 |
| string/replace | 1000 | 50.10 | 54.33 | 200.28 |
| string/case-convert | 2000 | 16.82 | 29.40 | 32.66 |
| string/substring | 10000 | 5.80 | 11.76 | 13.62 |
| string/trim | 10000 | 9.62 | 19.63 | 51.15 |
| string/startsWith-endsWith | 20000 | 11.11 | 10.20 | 8.97 |
| array/map-filter | 30000 | 2.69 | 1.44 | 3.36 |
| array/indexOf | 1000 | 2649.25 | 3340.85 | 3211.34 |
| dom/create-elements | 2000 | 13.83 | — | — |
| dom/set-attributes | 6000 | 10.96 | — | — |
| dom/read-attributes | 3000 | 11.91 | — | — |
| dom/modify-text | 2000 | 8.42 | — | — |
| mixed/csv-parse | 11000 | 77.05 | 70.94 | 108.37 |
| mixed/text-search | 40000 | 5.13 | 11.57 | 35.54 |
| mixed/fibonacci | 10000 | 6.54 | 15.53 | 16.20 |
| mixed/matrix-multiply | 125000 | 0.87 | 0.33 | 0.41 |
| mixed/sieve | 200000 | 5.63 | 2.65 | 1.18 |

## Speedup vs JS baseline

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 1.28x slower | 4.71x slower |
| string/concat-long | 1.15x faster | 4.49x slower |
| string/indexOf | 1.02x faster | 1.91x slower |
| string/includes | 1.02x slower | 2.91x slower |
| string/split | 4.24x slower | 5.74x slower |
| string/replace | 1.08x slower | 4.00x slower |
| string/case-convert | 1.75x slower | 1.94x slower |
| string/substring | 2.03x slower | 2.35x slower |
| string/trim | 2.04x slower | 5.32x slower |
| string/startsWith-endsWith | 1.09x faster | 1.24x faster |
| array/push-pop | 2.78x faster | 2.41x faster |
| array/sort-i32 | 1.18x slower | 1.07x slower |
| array/map-filter | 1.87x faster | 1.25x slower |
| array/reduce | 4.07x faster | 15.29x faster |
| array/indexOf | 1.26x slower | 1.21x slower |
| array/slice | 1.03x faster | 2.25x faster |
| array/reverse | 2.52x faster | 1.66x faster |
| array/forEach | 5.40x faster | 1.31x faster |
| array/find | 1.15x slower | 1.02x slower |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 1.09x faster | 1.41x slower |
| mixed/text-search | 2.25x slower | 6.93x slower |
| mixed/fibonacci | 2.38x slower | 2.48x slower |
| mixed/matrix-multiply | 2.63x faster | 2.12x faster |
| mixed/sieve | 2.12x faster | 4.77x faster |

## Binary sizes

| Benchmark | GC-native | Linear |
|-----------|-----------|--------|
| string/concat-short | 27.5KB | 39.8KB |
| string/concat-long | 4.3KB | 15.7KB |
| string/indexOf | 4.3KB | 16.4KB |
| string/includes | 4.4KB | 16.4KB |
| string/split | 46.1KB | 66.8KB |
| string/replace | 46.5KB | 67.6KB |
| string/case-convert | 50.9KB | 75.7KB |
| string/substring | 4.3KB | 15.2KB |
| string/trim | 39.4KB | 59.1KB |
| string/startsWith-endsWith | 40.8KB | 60.7KB |
| array/push-pop | 4.1KB | 26.8KB |
| array/sort-i32 | 4.6KB | 27.4KB |
| array/map-filter | 4.6KB | 27.3KB |
| array/reduce | 4.1KB | 26.8KB |
| array/indexOf | 4.2KB | 28.2KB |
| array/slice | 4.2KB | 28.7KB |
| array/reverse | 4.2KB | 27.0KB |
| array/forEach | 4.1KB | 26.8KB |
| array/find | 33.9KB | 48.5KB |
| dom/create-elements | — | — |
| dom/set-attributes | — | — |
| dom/read-attributes | — | — |
| dom/modify-text | — | — |
| mixed/csv-parse | 56.3KB | 79.9KB |
| mixed/text-search | 47.7KB | 69.6KB |
| mixed/fibonacci | 4.3KB | 7.3KB |
| mixed/matrix-multiply | 4.9KB | 28.2KB |
| mixed/sieve | 4.4KB | 27.7KB |

## Compile times

| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |
|-----------|-------------------|--------------------|----------------|-----------------|
| string/concat-short | 464.4ms | 1527.5ms | 251.9ms | 1570.5ms |
| string/concat-long | 145.1ms | 617.3ms | 145.7ms | 746.9ms |
| string/indexOf | 138.5ms | 649.1ms | 135.2ms | 767.5ms |
| string/includes | 121.9ms | 601.6ms | 121.8ms | 773.2ms |
| string/split | 355.8ms | 1724.2ms | 313.9ms | 1854.5ms |
| string/replace | 354.3ms | 1674.7ms | 315.3ms | 1815.3ms |
| string/case-convert | 299.1ms | 1704.2ms | 297.9ms | 1870.7ms |
| string/substring | 119.2ms | 620.1ms | 133.7ms | 728.8ms |
| string/trim | 237.8ms | 1654.8ms | 254.1ms | 1841.4ms |
| string/startsWith-endsWith | 278.5ms | 1649.3ms | 287.0ms | 1834.4ms |
| array/push-pop | 204.2ms | 678.2ms | 198.3ms | 724.0ms |
| array/sort-i32 | 227.9ms | 654.7ms | 231.8ms | 755.8ms |
| array/map-filter | 208.2ms | 674.2ms | 229.6ms | 748.8ms |
| array/reduce | 199.0ms | 652.5ms | 234.5ms | 760.3ms |
| array/indexOf | 212.7ms | 646.8ms | 247.2ms | 759.8ms |
| array/slice | 213.0ms | 632.9ms | 234.7ms | 760.3ms |
| array/reverse | 202.3ms | 642.8ms | 186.8ms | 726.9ms |
| array/forEach | 211.3ms | 650.1ms | 201.4ms | 743.8ms |
| array/find | 222.7ms | 1497.1ms | 258.5ms | 1618.1ms |
| dom/create-elements | — | — | — | — |
| dom/set-attributes | — | — | — | — |
| dom/read-attributes | — | — | — | — |
| dom/modify-text | — | — | — | — |
| mixed/csv-parse | 366.5ms | 1810.3ms | 395.2ms | 1939.3ms |
| mixed/text-search | 323.7ms | 1677.0ms | 281.8ms | 1866.7ms |
| mixed/fibonacci | 58.54ms | 620.0ms | 57.63ms | 676.8ms |
| mixed/matrix-multiply | 227.1ms | 666.1ms | 222.5ms | 788.1ms |
| mixed/sieve | 200.6ms | 704.3ms | 204.3ms | 766.2ms |
