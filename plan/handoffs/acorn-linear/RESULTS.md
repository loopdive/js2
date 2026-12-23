# Last comparison

Node 25.9.0, ARM64, 23 December 2026. Median times in milliseconds. One unmodified Acorn 8.16.0 ES2025 module self-parse. Eight process groups with 48 warmups and 48 balanced blocks per group, two measurements per lane and block. Speed is the paired V8 time divided by the lane time. The two controls use the same lin287 bytes. Startup components are separate medians. Direct uses the historical embedded input. The IR parser receives UTF-16 at runtime.

| Lane | Read and hash | Load or compile | Init | Input | Process and harness | Cold | Warm | V8 speed | Paired time change |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| base | 1.658 | 1.968 | 10.249 | 8.251 | 24.896 | 40.141 | 5.1411 | 0.7832× | -0.07 % |
| ctrl | 1.666 | 1.980 | 10.497 | 8.505 | 25.826 | 41.178 | 5.1515 | 0.7744× | +0.07 % |
| gc134 | 1.541 | 7.111 | 18.670 | 9.005 | 25.353 | 68.517 | 7.3523 | 0.5465× | +40.71 % |
| lin293 | 1.647 | 1.969 | 10.258 | 8.053 | 25.709 | 42.130 | 5.1507 | 0.7790× | -0.10 % |
| lin282 | 1.628 | 1.963 | 10.351 | 8.103 | 24.719 | 40.380 | 5.1461 | 0.7763× | +0.31 % |
| lin294 | 1.666 | 2.010 | 10.344 | 8.217 | 24.976 | 42.331 | 5.1790 | 0.7805× | -0.03 % |
| direct | 1.791 | 7.477 | 26.426 | 0.006 | 24.634 | 281.712 | 74.4007 | 0.0539× | – |
| v8 | 0.544 | 2.249 | 0.001 | 0.001 | 24.801 | 18.419 | 4.0405 | 1.0000× | – |

| Lane | Relative to | Time | 95% block bootstrap over groups | CPU | Faster groups |
|---|---|---:|---:|---:|---:|
| lin293 | base + ctrl | -0.10 % | -0.49 … +0.28 % | -0.14 % | 5/8 |
| lin294 | base + ctrl | -0.03 % | -0.98 … +0.90 % | +0.02 % | 4/8 |
| lin282 | base + ctrl | +0.31 % | +0.13 … +0.57 % | +0.22 % | 0/8 |
| lin294 | lin282 | -0.41 % | -1.18 … +0.03 % | -0.41 % | 6/8 |
| lin294 | lin293 | -0.12 % | -0.47 … +0.85 % | -0.13 % | 4/8 |
| lin293 | v8 | +28.38 % | +27.45 … +29.51 % | +28.33 % | 0/8 |
| lin294 | v8 | +28.13 % | +27.76 … +29.63 % | +28.12 % | 0/8 |
| base | v8 | +27.68 % | +27.05 … +29.67 % | +27.67 % | 0/8 |
| ctrl | base | +0.14 % | +0.03 … +1.47 % | +0.13 % | 1/8 |

## Build and memory

Single observations under varying load. The last column is the median retained increment over six ASTs.

| Lane | Compiler ms | O4 ms | Profile application and training ms | Module bytes | Bytes per AST |
|---|---:|---:|---:|---:|---:|
| lin287 | 52879.9 | 43744.0 | 1065.2 | 2616951 | 6168072 |
| lin293 | 39175.0 | 31141.2 | 723.9 | 2616392 | 6168072 |
| lin294 | 42059.3 | 37075.8 | 1587.4 | 2658350 | 6168072 |
| lin282 | 39966.1 | 32032.5 | 711.6 | 2614914 | 6168072 |

## Measured SHA-256 values

- base `46861df50c8927aa5c56439b39a92810a3f5726e76ff217cd4ce55d71858e2de`
- direct `61ca065345a7a430b250c7063adacb1753e89cac64d3dee0818d2c4a449a4ec9`
- ctrl `46861df50c8927aa5c56439b39a92810a3f5726e76ff217cd4ce55d71858e2de`
- gc134 `b283c167f13207e4e8612b02630fc0cfec65bc8b4bed124b476c6888f18caa35`
- lin293 `859364300a85f9042844ea503b6daeb395ad6158f853e5f3385bd2c7b24554e7`
- lin282 `0b71bdad05614992d95a77b32fbeca38e655ac8c755a0f71380232f54e2831b3`
- lin294 `54f3baad54c7d2fc73a56629e9389647c572479d76dddf5ca81b79aad580be13`
- v8 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`

## Correctness and tradeoffs

Both candidates passed type checking and 16 suites (557 tests on lin293, 558 on lin294). Across 89 ES5 and ES2015 Test262 files, 94 runs retained the same outcomes as lin282, including seven prior failures. Full editions remain unchecked. Each timed IR candidate passed 23 ASTs, 41,890 tokens, two API cases and three input replacements. The separate mutation program passed seven cases. All 256 prototype and 112 array checks passed.

Returning proven types to the argument analysis raises the number of known parameter types from 1,405 to 1,462. The second experiment adds 15 private specializations ahead of O4. It removes 686,488 counted instructions versus lin287 while adding 41,399 module bytes. Neither experiment demonstrates a warm speedup. The physical call ABI is unchanged. For the next iteration, examine the lifetime of layout and value proofs across calls. Preserve dynamic lookup after effects.
