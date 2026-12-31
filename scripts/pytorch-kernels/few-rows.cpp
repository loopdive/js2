// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <ATen/native/cpu/BlasKernel.cpp>

namespace at::native::cpublas {
// BLAS counts by columns, so its first matrix is the second here. The rows of b are the columns of the product.
extern "C" void multiply_few_rows(float* to, const float* a, const float* b, int rows, int inner, int columns) {
  gemm_transa_<float, float, float>(
      TransposeType::Transpose, columns, rows, inner, 1.f, b, inner, a, inner, 0.f, to, columns);
}
}
