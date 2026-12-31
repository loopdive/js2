// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// From the repo root, after scripts/cpython-interpreter/build.sh "$work":
// cd tests/fixtures/python/multiphase
// bash ../../../../scripts/cpython-interpreter/compiler.sh "$work" clang -I/include/python3.14 -shared duo.c -o duo.abi3.so
#define Py_LIMITED_API 0x030b0000
#include <Python.h>

static int loads;
static int prepare(PyObject *module) { return PyModule_AddIntConstant(module, "order", ++loads); }

static PyModuleDef_Slot slots[] = {{Py_mod_exec, prepare}, {0}};
static struct PyModuleDef first = {PyModuleDef_HEAD_INIT, "duo", NULL, 0, NULL, slots};
static struct PyModuleDef second = {PyModuleDef_HEAD_INIT, "extra", NULL, 0, NULL, slots};

PyMODINIT_FUNC PyInit_duo(void) { return PyModuleDef_Init(&first); }
PyMODINIT_FUNC PyInit_extra(void) { return PyModuleDef_Init(&second); }
/** "café" encoded as punycode, with underscores in place of dashes. */
PyMODINIT_FUNC PyInitU_caf_dma(void) { return PyModuleDef_Init(&second); }
