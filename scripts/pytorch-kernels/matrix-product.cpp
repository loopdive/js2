// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <ATen/native/cpu/BlasKernel.cpp>

namespace at::native::cpublas {
// BLAS counts by columns, so its first matrix is the second here. `by_rows`: the rows of b are the columns of the product.
extern "C" void multiply(float* to, const float* a, const float* b, int rows, int inner, int columns, int by_rows) {
  gemm_core_<float, float, float>(
      by_rows ? TransposeType::Transpose : TransposeType::NoTranspose, TransposeType::NoTranspose, columns, rows, inner,
      1.f, b, by_rows ? inner : columns, a, inner, 0.f, to, columns);
}
}
