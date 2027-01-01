// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// This library has no Python initializer. Its data must be relative to its own relocation base.
#define EXPORTED __attribute__((visibility("default")))
EXPORTED int factor = 7;

EXPORTED int scale(int n) { return factor * n; }
EXPORTED int apply(int n, int (*transform)(int)) { return transform(scale(n)); }
EXPORTED long long twice(long long (*f)(long long), long long n) { return f(f(n)); }
EXPORTED void *opaque(void *p) { return p; }
