// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// XNNPACK's matrix product: five rows and eight columns at a time, so that the sums stay in registers.
// XNNPACK is the library that PyTorch has for phones and browsers.
#include <math.h>

#include <f32-gemm/gen/f32-gemm-5x8-wasmsimd-splat.c>
#include <x32-packw/gen/x32-packw-x8-gemm-gio-scalar.c>
#include <x32-packw/gen/x32-packw-x8-gemm-goi-wasmsimd-u4.c>

enum { ROWS = 5, COLUMNS = 8 };

void multiply_few_rows(float* to, const float* a, const float* b, int rows, int inner, int columns);

// `by_rows`: the rows of b are the columns of the usual product. `block` has room for COLUMNS * (inner + 1) numbers: eight
// columns of b side by side. To put them there pays off from four rows on.
void multiply(
    float* to, const float* a, const float* b, int rows, int inner, int columns, int by_rows, float* block) {
  if (by_rows && rows < 4) {
    multiply_few_rows(to, a, b, rows, inner, columns);
    return;
  }
  for (int column = 0; column < columns; column += COLUMNS) {
    int width = columns - column < COLUMNS ? columns - column : COLUMNS;
    const uint32_t* from = (const uint32_t*)(by_rows ? b + column * inner : b + column);
    if (by_rows)
      xnn_x32_packw_gemm_goi_ukernel_x8__wasmsimd_u4(
          1, width, inner, COLUMNS, 1, 1, from, NULL, NULL, (uint32_t*)block, 0, NULL);
    else
      xnn_x32_packw_gemm_gio_ukernel_x8__scalar(
          1, width, inner, COLUMNS, 1, 1, columns, from, NULL, NULL, (uint32_t*)block, 0, NULL);
    for (int row = 0; row < rows; row += ROWS)
      xnn_f32_gemm_ukernel_5x8__wasmsimd_splat(
          rows - row < ROWS ? rows - row : ROWS, width, inner * sizeof(float), a + row * inner, inner * sizeof(float),
          block, to + row * columns + column, columns * sizeof(float), COLUMNS * sizeof(float), NULL);
  }
}
