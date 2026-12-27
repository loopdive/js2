// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a library can contain that its loader has to care for (tests/issue-10120-python-extensions.test.ts). */
#include <Python.h>
#include <string.h>

/** Starts as zero, so the library has no data for it. */
static int added;
/** Data of another file (names.cpp): reached through a variable of the library. */
extern const char *tally_names[];
extern int tally_checked(int);
/** Data with the address of a function of the interpreter. */
static PyObject *(*const make_text)(const char *) = PyUnicode_FromString;

static PyObject *add(PyObject *self, PyObject *number) {
  long value = PyLong_AsLong(number);
  if (value == -1 && PyErr_Occurred()) return NULL;
  added += tally_checked(value);
  return PyLong_FromLong(added);
}

/** Without the second parameter that it is called with, as many packages have it. */
static PyObject *name(PyObject *self) { return make_text(tally_names[added > 1 ? 2 : added]); }

static PyObject *longest(PyObject *self, PyObject *words) {
  Py_ssize_t most = 0;
  for (Py_ssize_t i = 0; i < PyList_Size(words); i++) {
    const char *word = PyUnicode_AsUTF8(PyList_GetItem(words, i));
    if (!word) return NULL;
    most = Py_MAX(most, (Py_ssize_t)strlen(word));
  }
  return PyLong_FromSsize_t(most);
}

/** Not hashable, which Python finds out by comparing the address of the function. */
static PyTypeObject Mark = {
    PyVarObject_HEAD_INIT(NULL, 0).tp_name = "tally.Mark",
    .tp_basicsize = sizeof(PyObject),
    .tp_flags = Py_TPFLAGS_DEFAULT,
    .tp_new = PyType_GenericNew,
    .tp_hash = PyObject_HashNotImplemented,
};
static int prepare(PyObject *module) { return PyModule_AddType(module, &Mark); }

static PyMethodDef functions[] = {
    {"add", add, METH_O, NULL},
    {"name", (PyCFunction)(void (*)(void))name, METH_NOARGS, NULL},
    {"longest", longest, METH_O, NULL},
    {NULL},
};
static PyModuleDef_Slot slots[] = {{Py_mod_exec, prepare}, {0}};
static struct PyModuleDef definition = {PyModuleDef_HEAD_INIT, "tally", NULL, 0, functions, slots};

PyMODINIT_FUNC PyInit_tally(void) { return PyModuleDef_Init(&definition); }
