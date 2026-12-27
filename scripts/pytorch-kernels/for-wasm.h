// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Read before PyTorch's headers: what they expect of a system and WebAssembly lacks.
#pragma once
#include <condition_variable>
#include <cstdio>
#include <mutex>
#include <shared_mutex>
#include <thread>

// WASI's C++ library is made without threads.
namespace std {
struct mutex {
  void lock() {}
  void unlock() {}
};
struct recursive_mutex : mutex {};
struct shared_mutex : mutex {};
struct condition_variable {
  void notify_all() {}
  template <class... A> void wait(A&&...) {}
};
template <class M> struct shared_lock { explicit shared_lock(M&) {} };
template <class... M> struct scoped_lock { explicit scoped_lock(M&...) {} };
}

// A size has 32 bits, and SymInt multiplies by numbers of 64 only.
#include <c10/core/SymInt.h>
namespace c10 {
inline SymInt operator*(const SymInt& a, size_t b) { return a * SymInt(static_cast<int64_t>(b)); }
}
