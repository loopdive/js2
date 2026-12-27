// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <ATen/native/cpu/layer_norm_kernel.cpp>

namespace at::native {
// What LayerNormKernelImplInternal does with each row of its tensors.
extern "C" void layer_norm(
    float* to, const float* x, const float* scale, const float* offset, int rows, int n, float epsilon) {
  for (int row = 0; row < rows; row++, to += n, x += n) {
    auto [mean, variance] = RowwiseMoments(x, n);
    LayerNormSecondPass<float>(x, scale, offset, to, n, 1 / std::sqrt(variance + epsilon), -mean);
  }
}
}
