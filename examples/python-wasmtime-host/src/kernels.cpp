// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// PyTorch's operators on numbers that lie in the memory of a WebAssembly program. They are not copied. The host has
// checked that all of them lie inside. Each function answers whether it worked: no exception may leave it.
#include <ATen/ATen.h>
#include <ATen/Parallel.h>

namespace {
at::Tensor at_address(const float* numbers, at::IntArrayRef sizes) {
  return at::from_blob(const_cast<float*>(numbers), sizes, at::kFloat);
}

template <class Work>
bool works(Work work) {
  at::InferenceMode without_gradients;
  try {
    work();
    return true;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return false;
  }
}
}

extern "C" {
void kernels_use_threads(int count) { at::set_num_threads(count); }

bool kernels_multiply(
    float* to, const float* a, const float* b, int64_t rows, int64_t inner, int64_t columns, bool by_rows) {
  return works([&] {
    at::Tensor product = at_address(to, {rows, columns});
    at::Tensor second = by_rows ? at_address(b, {columns, inner}).t() : at_address(b, {inner, columns});
    at::mm_out(product, at_address(a, {rows, inner}), second);
  });
}

bool kernels_softmax(float* to, const float* x, int64_t rows, int64_t n) {
  return works([&] {
    at::Tensor shares = at_address(to, {rows, n});
    at::softmax_out(shares, to == x ? shares : at_address(x, {rows, n}), -1);
  });
}

bool kernels_gelu(float* to, const float* x, int64_t count, bool with_tanh) {
  return works([&] {
    at::Tensor result = at_address(to, {count});
    at::gelu_out(result, to == x ? result : at_address(x, {count}), with_tanh ? "tanh" : "none");
  });
}

// Without `scale` or `offset` the pointer is null.
bool kernels_layer_norm(
    float* to, const float* x, const float* scale, const float* offset, int64_t rows, int64_t n, float epsilon) {
  return works([&] {
    auto optional = [&](const float* numbers) {
      return numbers ? std::optional<at::Tensor>(at_address(numbers, {n})) : std::nullopt;
    };
    at_address(to, {rows, n}).copy_(at::layer_norm(at_address(x, {rows, n}), {n}, optional(scale), optional(offset), epsilon));
  });
}
}
