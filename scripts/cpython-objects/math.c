// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The evaluator owns the Python objects. Zero is NULL, handles 1 and 2
// identify input iterators or tuples, and subsequent handles are values.
#include <assert.h>
#include <errno.h>
#include <float.h>
#include <limits.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef void PyObject;
typedef int Py_ssize_t;
typedef PyObject *(*iternextfunc)(PyObject *);
#define CALLBACK(name) __attribute__((import_module("python"), import_name(#name)))
#define EXPORT(name) __attribute__((export_name(#name)))
CALLBACK(pull) PyObject *pull(PyObject *);
CALLBACK(release) void release(PyObject *);
CALLBACK(kind) int kind(PyObject *);
CALLBACK(number) double number(PyObject *, int);
CALLBACK(box) PyObject *box(double, int);
CALLBACK(add) PyObject *add(PyObject *, PyObject *);
CALLBACK(multiply) PyObject *multiply(PyObject *, PyObject *);

static const struct { iternextfunc tp_iternext; } iterator_type = {pull};
static int sizes[2], error;
static const char *message;
enum { PyExc_OverflowError=1, PyExc_ValueError, PyExc_MemoryError };

#define Py_TYPE(obj) (&iterator_type)
#define PyObject_GetIter(seq) (seq)
#define PyIter_Next pull
#define Py_DECREF release
#define Py_XDECREF(obj) do { if (obj) release(obj); } while (0)
#define Py_CLEAR(obj) do { release(obj); (obj) = NULL; } while (0)
#define Py_SETREF(obj, value) do { release(obj); (obj) = (value); } while (0)
#define PyLong_CheckExact(obj) (kind(obj) == 1)
#define PyFloat_CheckExact(obj) (kind(obj) == 2)
#define PyBool_Check(obj) (kind(obj) == 3)
#define PyFloat_AS_DOUBLE(obj) number(obj, 0)
#define ASSIGN_DOUBLE(x, obj, label) ((x) = number(obj, 0))
#define PyLong_FromLong(x) box(x, 1)
#define PyFloat_FromDouble(x) box(x, 0)
#define PyNumber_Add add
#define PyNumber_Multiply multiply
#define PyTuple_Check(obj) 1
#define PySequence_Tuple(obj) (obj)
#define PyTuple_GET_SIZE(obj) sizes[(int)(obj) - 1]
#define PyTuple_GET_ITEM(obj,i) ((PyObject *)(3 + ((int)(obj) == 1 ? 0 : sizes[0]) + (i)))
#define PyErr_SetString(code, msg) do { error = (code); message = (msg); } while (0)
#define PyErr_Format PyErr_SetString
#define PyErr_Occurred() error
#define PyErr_Clear() (error = 0)
// pull() maps exhaustion to NULL and propagates other Python exceptions.
#define PyErr_ExceptionMatches(type) 0
#define PyMem_Malloc malloc
#define PyMem_Realloc realloc
#define PyMem_Free free
#define PY_SSIZE_T_MAX INT_MAX
#define Py_NAN NAN
#define Py_INFINITY INFINITY
#define Py_UNREACHABLE() __builtin_unreachable()

static PyObject *PyErr_NoMemory(void) {
    PyErr_SetString(PyExc_MemoryError, "");
    return NULL;
}
static long PyLong_AsLongAndOverflow(PyObject *obj, int *overflow) {
    double x = number(obj, 1);
    *overflow = x > LONG_MAX || x < LONG_MIN;
    return *overflow ? -1 : (long)x;
}
static double PyLong_AsDouble(PyObject *obj) {
    double x = number(obj, 1);
    if (isfinite(x)) return x;
    error = PyExc_OverflowError;
    return -1;
}

// Python has already checked __index__, the sign, and saturated to uint64_t.
static uint64_t step_count;
#define Py_None NULL
#define PyNumber_Index(obj) (obj)
#define _PyLong_IsNegative(obj) 0
#define PyLong_AsUnsignedLongLong(obj) step_count

static int exponent;
static double mantissa;
#define Py_BuildValue(format,x,i) (exponent = (i), mantissa = (x), (PyObject *)1)
#include "math-body.h"

EXPORT(nextafter) PyObject *advance(double x, double y, uint64_t count, int given) {
    step_count = count;
    return math_nextafter_impl(NULL, x, y, given ? (PyObject *)1 : Py_None);
}
EXPORT(frexp) double decompose(double x) {
    math_frexp_impl(NULL, x);
    return mantissa;
}
EXPORT(exponent) int exponent_value(void) { return exponent; }
EXPORT(ulp) double ulp_value(double x) { return math_ulp_impl(NULL, x); }
EXPORT(inv) double quantile(double p, double mu, double sigma) {
    return _statistics__normal_dist_inv_cdf_impl(NULL, p, mu, sigma);
}

EXPORT(fsum) PyObject *sum(void) { return math_fsum(NULL, (PyObject *)1); }
EXPORT(sumprod) PyObject *dot(void) { return math_sumprod_impl(NULL, (PyObject *)1, (PyObject *)2); }
EXPORT(dist) PyObject *distance(int p, int q) {
    sizes[0] = p;
    sizes[1] = q;
    return math_dist_impl(NULL, (PyObject *)1, (PyObject *)2);
}
EXPORT(hypot) PyObject *norm(int count) {
    PyObject **args = malloc(sizeof(*args) * count);
    if (!args && count) return PyErr_NoMemory();
    for (int i = 0; i < count; ++i) args[i] = (PyObject *)(i + 3);
    PyObject *result = math_hypot_impl(NULL, args, count);
    free(args);
    return result;
}
EXPORT(code) int code(void) { return error; }
EXPORT(detail) const char *detail(void) { return message; }

EXPORT(gamma) double gamma_value(double x) { return m_tgamma(x); }
EXPORT(lgamma) double log_gamma(double x) { return m_lgamma(x); }
EXPORT(erf) double error_function(double x) { return erf(x); }
EXPORT(erfc) double complement(double x) { return erfc(x); }
