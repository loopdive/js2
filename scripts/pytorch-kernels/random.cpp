// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <ATen/core/DistributionsHelper.h>
#include <ATen/core/MT19937RNGEngine.h>
#include <ATen/cpu/vec/vec.h>
#include <ATen/native/cpu/Loops.h>
#include <c10/core/GeneratorImpl.h>
#include <torch/headeronly/cpu/vec/vec_half.h>

// PyTorch has vectors of eight for the logarithm, sine and cosine, in the instructions of x86. SIMDe writes them in Wasm's.
#define SIMDE_ENABLE_NATIVE_ALIASES
#include <simde/x86/avx2.h>
// WebAssembly has no step that multiplies and adds with one rounding.
#define _mm256_fmadd_ps(a, b, c) _mm256_add_ps(_mm256_mul_ps(a, b), c)
#define CPU_CAPABILITY_AVX2
#include <ATen/native/cpu/DistributionTemplates.h>

namespace {
// What PyTorch's distributions ask of at::CPUGeneratorImpl.
struct Generator {
  at::mt19937 engine;
  std::optional<double> spare;

  uint32_t random() { return engine(); }
  uint64_t random64() {
    uint32_t high = engine(), low = engine();
    return static_cast<uint64_t>(high) << 32 | low;
  }
  std::optional<double> next_double_normal_sample() { return spare; }
  void set_next_double_normal_sample(std::optional<double> value) { spare = value; }
};
// Nothing runs before the program, so that the first use makes the generator.
alignas(Generator) char memory[sizeof(Generator)];
bool made;
}

extern "C" void seed(double value) {
  new (memory) Generator{at::mt19937(static_cast<int64_t>(value)), std::nullopt};
  made = true;
}

static Generator* get_generator() {
  if (!made) seed(c10::default_rng_seed_val);
  return reinterpret_cast<Generator*>(memory);
}

extern "C" double uniform_double() { return at::uniform_real_distribution<double>(0, 1)(get_generator()); }

extern "C" void uniform(float* to, int count, float from, float end) {
  at::uniform_real_distribution<float> numbers(from, end);
  Generator* generator = get_generator();
  for (int i = 0; i < count; i++) to[i] = numbers(generator);
}

extern "C" void random_integers(int* to, int count, int from, unsigned range) {
  at::uniform_int_from_to_distribution<int> numbers(range, from);
  Generator* generator = get_generator();
  for (int i = 0; i < count; i++) to[i] = numbers(generator);
}

extern "C" void normal(float* to, int count, double mean, double deviation) {
  if (count < 16) {
    at::normal_distribution<double> numbers(mean, deviation);
    Generator* generator = get_generator();
    for (int i = 0; i < count; i++) to[i] = numbers(generator);
    return;
  }
  const __m256 two_pi = _mm256_set1_ps(2.0f * c10::pi<double>), one = _mm256_set1_ps(1), minus_two = _mm256_set1_ps(-2);
  const __m256 means = _mm256_set1_ps(mean), deviations = _mm256_set1_ps(deviation);
  auto sixteen = [&](float* at) {
    at::native::templates::cpu::normal_fill_16_AVX2(at, &two_pi, &one, &minus_two, &means, &deviations);
  };
  uniform(to, count, 0, 1);
  for (int i = 0; i + 16 <= count; i += 16) sixteen(to + i);
  if (count % 16) {
    uniform(to + count - 16, 16, 0, 1);
    sixteen(to + count - 16);
  }
}
