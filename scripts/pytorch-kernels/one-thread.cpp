// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// What `at::parallel_for` asks for, where there is one thread.
#include <ATen/Parallel.h>

namespace at {
int get_thread_num() { return 0; }
namespace internal {
void set_thread_num(int) {}
}
}
namespace c10 {
ParallelGuard::ParallelGuard(bool) {}
ParallelGuard::~ParallelGuard() {}
}
