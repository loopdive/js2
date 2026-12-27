// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// What PyTorch's kernels ask of its library: there is one thread, and arguments are checked before a kernel is called.
#include <ATen/Parallel.h>

namespace at {
int get_thread_num() { return 0; }
namespace internal {
void set_thread_num(int) {}
}
}
namespace c10 {
namespace detail {
void torchCheckFail(const char*, const char*, uint32_t, const char*) { __builtin_trap(); }
}
ParallelGuard::ParallelGuard(bool) {}
ParallelGuard::~ParallelGuard() {}
}
