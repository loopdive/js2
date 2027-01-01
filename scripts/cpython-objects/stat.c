// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Scalar boundary for Modules/_stat.c. The evaluator handles Python's index
// protocol and validates the unsigned long before entering the C methods.
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <sys/stat.h>

#define EXPORT(name) __attribute__((export_name(#name)))
#define Py_ARRAY_LENGTH(a) (sizeof(a) / sizeof((a)[0]))
#define PyDoc_STRVAR(name, text) static const char name[] = text
#define METH_O 8
typedef unsigned long PyObject;
typedef struct {
    const char *name;
    PyObject *(*call)(PyObject *, PyObject *);
    int flags;
    const char *doc;
} PyMethodDef;

_Static_assert((mode_t)-1 == UINT32_MAX && sizeof(mode_t) == 4, "expected WASI modes");
#define _PyLong_AsMode_t(arg) (*(arg))
#define PyErr_Occurred() 0

static PyObject result;
static PyObject *PyLong_FromUnsignedLong(unsigned long value) {
    result = value;
    return &result;
}
#define PyBool_FromLong(value) PyLong_FromUnsignedLong(!!(value))

static PyObject *PyUnicode_FromStringAndSize(const char *text, size_t length) {
    static char mode[11];
    if (length != 10) __builtin_trap();
    memcpy(mode, text, length);
    return PyLong_FromUnsignedLong((uintptr_t)mode);
}

static struct { const char *name; long value; } constants[64];
static int count;
static int PyModule_AddIntConstant(PyObject *module, const char *name, long value) {
    if (count >= Py_ARRAY_LENGTH(constants)) return -1;
    constants[count].name = name;
    constants[count++].value = value;
    return 0;
}

#include "stat-body.h"

EXPORT(init) int init(void) {
    count = 0;
    if (stat_exec(NULL) < 0) __builtin_trap();
    return count;
}
EXPORT(key) const char *key(int i) { return constants[i].name; }
EXPORT(value) long value(int i) { return constants[i].value; }
EXPORT(method) const char *method(int i) { return stat_methods[i].name; }
EXPORT(doc) const char *doc(int i) { return i < 0 ? module_doc : stat_methods[i].doc; }
EXPORT(invoke) unsigned long invoke(int i, unsigned long mode) {
    return *stat_methods[i].call(NULL, &mode);
}
