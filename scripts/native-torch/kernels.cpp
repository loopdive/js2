// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The functions of the module `pytorch` for a native program. Nothing separates such a program from its process, so the
// addresses are not checked, unlike in the sandbox of `examples/python-wasmtime-host/`.
#include <cstdint>
#include <cstdio>
#include <cstdlib>

extern "C" {
bool kernels_multiply(float*, const float*, const float*, int64_t, int64_t, int64_t, bool by_rows);
bool kernels_softmax(float*, const float*, int64_t, int64_t);
bool kernels_gelu(float*, const float*, int64_t, bool with_tanh);
bool kernels_layer_norm(float*, const float*, const float*, const float*, int64_t, int64_t, float);
}

namespace {
/** As `src/native/runtime-c.ts` declares it. */
struct Memory {
  uint8_t* base;
  uint32_t pages, max;

  float* at(uint32_t address) const { return reinterpret_cast<float*>(base + address); }
  float* at_or_null(uint32_t address) const { return address ? at(address) : nullptr; }
};

void need(bool worked) {
  if (worked) return;
  std::fputs("js2: the program stopped: PyTorch refused a calculation\n", stderr);
  std::exit(134);
}
}

extern "C" {
void js2_pytorch_multiply(
    const Memory* m, uint32_t to, uint32_t a, uint32_t b, int rows, int inner, int columns, int by_rows, uint32_t) {
  need(kernels_multiply(m->at(to), m->at(a), m->at(b), rows, inner, columns, by_rows));
}
void js2_pytorch_softmax(const Memory* m, uint32_t to, uint32_t x, int rows, int n) {
  need(kernels_softmax(m->at(to), m->at(x), rows, n));
}
void js2_pytorch_gelu(const Memory* m, uint32_t to, uint32_t x, int count) {
  need(kernels_gelu(m->at(to), m->at(x), count, false));
}
void js2_pytorch_gelu_tanh(const Memory* m, uint32_t to, uint32_t x, int count) {
  need(kernels_gelu(m->at(to), m->at(x), count, true));
}
void js2_pytorch_layer_norm(
    const Memory* m, uint32_t to, uint32_t x, uint32_t scale, uint32_t offset, int rows, int n, float epsilon) {
  need(kernels_layer_norm(m->at(to), m->at(x), m->at_or_null(scale), m->at_or_null(offset), rows, n, epsilon));
}
}
