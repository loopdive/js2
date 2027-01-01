// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The Wasm call stack can fill before CPython's linear-memory stack check fires.
// Keep that check and bound recursive _as_parameter_ conversions on each thread.
#include <Python.h>
#include "pycore_ceval.h"

static _Thread_local int conversions;

static int enter_conversion(const char *where) {
  if (conversions >= Py_GetRecursionLimit()) {
    PyErr_Format(PyExc_RecursionError, "maximum recursion depth exceeded%s", where);
    return 1;
  }
  if (_Py_EnterRecursiveCall(where)) return 1;
  conversions++;
  return 0;
}

static void leave_conversion(void) {
  conversions--;
  _Py_LeaveRecursiveCall();
}

#define _Py_EnterRecursiveCall enter_conversion
#define _Py_LeaveRecursiveCall leave_conversion
#include "_ctypes.c"
