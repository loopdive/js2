// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What C++ needs of its runtime where wasi-sdk has none: a library that throws ends the program with a message. */
#include <Python.h>

void *__cxa_allocate_exception(size_t size) { return PyMem_RawMalloc(size); }

_Noreturn void __cxa_throw(void *exception, void *type, void (*destroy)(void *)) {
  Py_FatalError("a package threw an exception in C++, which js2 does not support");
}
