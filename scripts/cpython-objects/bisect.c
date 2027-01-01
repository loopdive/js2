// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The evaluator owns all objects until the call returns. These handles never
// cross into the memory of the emitted Python program.
#include <assert.h>
#include <stddef.h>

typedef int Py_ssize_t;
typedef struct object PyObject;
typedef PyObject *(*ssizeargfunc)(PyObject *, Py_ssize_t);
typedef PyObject *(*richcmpfunc)(PyObject *, PyObject *, int);
typedef struct { richcmpfunc tp_richcompare; } PyTypeObject;
typedef struct { PyObject *str_insert; } bisect_state;

#define CALLBACK(name) __attribute__((import_module("python"), import_name(#name)))
CALLBACK(size) int PySequence_Size(PyObject *);
CALLBACK(sequence) void check_sequence(PyObject *);
CALLBACK(item) PyObject *read_item(PyObject *, int);
CALLBACK(apply) PyObject *PyObject_CallOneArg(PyObject *, PyObject *);
CALLBACK(less) int less(PyObject *, PyObject *);
CALLBACK(exactList) int PyList_CheckExact(PyObject *);
CALLBACK(insert) int PyList_Insert(PyObject *, int, PyObject *);

static ssizeargfunc get_sq_item(PyObject *a) {
    check_sequence(a);
    return read_item;
}

// Delegate the complete comparison protocol (including NotImplemented and
// truth conversion) to the evaluator via CPython's generic comparison branch.
static PyTypeObject generic;
#define Py_TYPE(o) (&generic)
#define Py_IS_TYPE(o, t) 0
#define PyObject_RichCompareBool(a, b, op) less(a, b)
#define Py_LT 0
#define PyObject_IsTrue(o) (__builtin_unreachable(), 0)
#define Py_True ((PyObject *)-1)
#define Py_False ((PyObject *)-2)
#define Py_NotImplemented ((PyObject *)-3)
#define Py_None ((PyObject *)1)
#define Py_RETURN_NONE return Py_None
#define Py_DECREF(o) ((void)0)
#define Py_XDECREF(o) ((void)0)
#define Py_SETREF(o, v) ((o) = (v))
#define Py_EnterRecursiveCall(where) 0
#define Py_LeaveRecursiveCall() ((void)0)
// The sole local exception is a negative lo, reported by the -1 return.
// Errors in callbacks propagate directly to the evaluator.
#define PyErr_SetString(type, text) ((void)0)
// The only method used by _bisect is insert. Its Python return value
// is discarded. An exception unwinds the callback like a failed PyList_Insert.
static bisect_state state;
static bisect_state *get_bisect_state(PyObject *module) { return &state; }
static PyObject *_PyObject_CallMethod(PyObject *a, PyObject *name,
                                     const char *format, int i, PyObject *x) {
    return PyList_Insert(a, i, x) < 0 ? NULL : Py_None;
}

#include "bisect-body.h"

__attribute__((export_name("invoke")))
int invoke(int left, int insert, int lo, int hi, int keyed) {
    PyObject *a = (PyObject *)2, *x = (PyObject *)3;
    PyObject *key = keyed ? (PyObject *)4 : Py_None;
    if (!insert) return left ? _bisect_bisect_left_impl(NULL, a, x, lo, hi, key)
                             : _bisect_bisect_right_impl(NULL, a, x, lo, hi, key);
    PyObject *result = left ? _bisect_insort_left_impl(NULL, a, x, lo, hi, key)
                            : _bisect_insort_right_impl(NULL, a, x, lo, hi, key);
    return result ? 0 : -1;
}
