// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// CPython's native module ABI for js2 functions of three doubles.
import type { ProgramMain } from "./build-executable.js";
import { binding, checkedEntries, type LibraryBinding } from "./python-bindings-c.js";
import { PYTHON_OUTPUT_C } from "./python-c.js";

/** Only for pure functions. The shared instance must never retain Python objects. */
export function pythonLibraryMain(binary: Uint8Array, libraries: readonly LibraryBinding[]): ProgramMain {
  return {
    entries: checkedEntries(binary, libraries),
    text: `
#include <Python.h>
#if PY_VERSION_HEX < 0x030e0000 || PY_VERSION_HEX >= 0x030f0000
#error "Expected CPython 3.14"
#endif
${PYTHON_OUTPUT_C}
extern double js2_take_y(void), js2_take_z(void);
extern struct { u32 tag; u64 values[]; } js2_thrown;

/* Even two ordinary interpreters can execute simultaneously with separate GILs.
   Only native scratch space is shared. Each module gets its own Python dict. */
static PyMutex instance_lock;

static int read_triple(PyObject *args, PyObject *kwargs, const char *format, char **keys,
                       double *a, double *b, double *c) {
  if (!kwargs && PyTuple_GET_SIZE(args) == 3) {
    PyObject *x = PyTuple_GET_ITEM(args, 0), *y = PyTuple_GET_ITEM(args, 1), *z = PyTuple_GET_ITEM(args, 2);
    if (PyFloat_CheckExact(x) && PyFloat_CheckExact(y) && PyFloat_CheckExact(z)) {
      *a = PyFloat_AS_DOUBLE(x);
      *b = PyFloat_AS_DOUBLE(y);
      *c = PyFloat_AS_DOUBLE(z);
      return 1;
    }
  }
  return PyArg_ParseTupleAndKeywords(args, kwargs, format, keys, a, b, c);
}

static PyObject *make_triple(double x, double y, double z) {
  PyObject *tuple = PyTuple_New(3);
  if (!tuple) return NULL;
  const double values[] = {x, y, z};
  for (int i = 0; i < 3; i++) {
    PyObject *value = PyFloat_FromDouble(values[i]);
    if (!value) {
      Py_DECREF(tuple);
      return NULL;
    }
    PyTuple_SET_ITEM(tuple, i, value);
  }
  return tuple;
}

/* Collect the complete error while we own the instance. Constructing a Python
   exception can call Python (even this same module), so release it first. */
static PyObject *leave_with_error(const char *name) {
  js2_thrown.tag = 0;
  int32_t start, end;
  int32_t size = raised_range(&start, &end) ? end - start : 0;
  Py_UCS2 *units = size ? malloc(sizeof(*units) * size) : NULL;
  if (units) for (int32_t i = 0; i < size; i++) units[i] = unit_at(start + i);
  PyMutex_Unlock(&instance_lock);
  if (!size) return PyErr_Format(PyExc_RuntimeError, "exception in compiled function %s", name);
  if (!units) return PyErr_NoMemory();
  PyObject *text = PyUnicode_FromKindAndData(PyUnicode_2BYTE_KIND, units, size);
  free(units);
  if (!text) return NULL;
  Py_ssize_t split = PyUnicode_FindChar(text, ':', 0, size, 1);
  PyObject *kind = split < 0 ? Py_NewRef(text) : PyUnicode_Substring(text, 0, split);
  if (kind) {
    PyObject *type;
    if (PyDict_GetItemRef(PyEval_GetBuiltins(), kind, &type) >= 0) {
      if (!type || !PyExceptionClass_Check(type)) PyErr_SetObject(PyExc_RuntimeError, text);
      else if (split < 0) PyErr_SetNone(type);
      else {
        PyObject *message = PyUnicode_Substring(text, split + 2, size);
        if (message) { PyErr_SetObject(type, message); Py_DECREF(message); }
      }
      Py_XDECREF(type);
    }
    Py_DECREF(kind);
  }
  Py_DECREF(text);
  return NULL;
}

${libraries.map(binding).join("\n")}
static struct _inittab builtins[] = {
${libraries.map(({ name }) => `  {"${name}", open_${name}},`).join("\n")}
  {NULL, NULL}
};

int main(int argc, char **argv) {
  /* Do not silently run an existing static accelerator under the same name. */
  for (struct _inittab *p = PyImport_Inittab; p->name; p++)
    for (struct _inittab *b = builtins; b->name; b++)
      if (!strcmp(p->name, b->name)) {
        fprintf(stderr, "duplicate built-in Python module %s\\n", b->name);
        return 1;
      }
  js2_prepare(argc, argv);
  js2___module_init();
  if (js2_thrown.tag || PyImport_ExtendInittab(builtins) < 0) {
    fputs("cannot initialize compiled libraries\\n", stderr);
    return 1;
  }
  return Py_BytesMain(argc, argv);
}
`,
  };
}
