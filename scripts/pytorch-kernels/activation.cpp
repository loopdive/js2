// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <ATen/cpu/vec/functional.h>
#include <ATen/native/cpu/Gelu.h>
#include <ATen/native/cpu/SoftMaxKernel.cpp>

namespace at::native {
extern "C" void softmax(float* to, const float* x, int rows, int n) { _vec_softmax_lastdim<float>(x, to, rows, n); }

extern "C" void gelu(float* to, const float* x, int count) {
  vec::map<float>([](vec::Vectorized<float> v) { return vectorized_gelu(v); }, to, x, count);
}

extern "C" void gelu_tanh(float* to, const float* x, int count) {
  vec::map<float>([](vec::Vectorized<float> v) { return vectorized_gelu_approximated_with_tanh(v); }, to, x, count);
}
}
