/*
 * Functions that take the place of CPython's own in the link. Each cuts off a part that compiled programs do not have:
 * the interpreter of bytecode, imports, codecs other than UTF-8, warnings, and reports on the standard error output.
 * What a program can ask for raises an exception; what only a fault reaches stops the program.
 */
#include <Python.h>
#include "pycore_interpframe.h"
#include "pycore_runtime.h"

static PyObject *
unsupported(const char *what)
{
    PyErr_Format(PyExc_NotImplementedError, "%s is not supported in a compiled program", what);
    return NULL;
}

PyObject *_PyEval_EvalFrameDefault(PyThreadState *t, _PyInterpreterFrame *f, int e) { return unsupported("bytecode"); }
PyObject *PyImport_ImportModuleLevelObject(PyObject *n, PyObject *g, PyObject *l, PyObject *f, int v) { return unsupported("an import"); }
PyObject *PyImport_Import(PyObject *n) { return unsupported("an import"); }
PyObject *PyImport_ImportModule(const char *n) { return unsupported("an import"); }
PyObject *_PyImport_GetModuleAttr(PyObject *m, PyObject *a) { return unsupported("an import"); }
PyObject *_PyImport_GetModuleAttrString(const char *m, const char *a) { return unsupported("an import"); }
PyObject *PyImport_GetModule(PyObject *n) { return NULL; }
PyObject *_PyCodec_EncodeText(PyObject *o, const char *e, const char *r) { return unsupported("this codec"); }
PyObject *_PyCodec_DecodeText(PyObject *o, const char *e, const char *r) { return unsupported("this codec"); }
PyObject *PyCodec_Encode(PyObject *o, const char *e, const char *r) { return unsupported("this codec"); }
PyObject *PyCodec_Decode(PyObject *o, const char *e, const char *r) { return unsupported("this codec"); }

static PyObject *strict(PyObject *module, PyObject *error) { return PyCodec_StrictErrors(error); }
static PyMethodDef strict_errors = {"strict_errors", strict, METH_O};
PyObject *
PyCodec_LookupError(const char *name)
{
    if (name == NULL || strcmp(name, "strict") == 0) return PyCFunction_New(&strict_errors, NULL);
    return unsupported("this error handler");
}

PyObject *Py_GenericAlias(PyObject *o, PyObject *a) { return unsupported("a type with arguments"); }

/* The power of a negative number that has a fraction in its exponent is the one way to a complex number. */
static PyObject *complex_power(PyObject *v, PyObject *w, PyObject *z) { return unsupported("a complex number"); }
static PyNumberMethods complex_number = {.nb_power = complex_power};
PyTypeObject PyComplex_Type = {PyVarObject_HEAD_INIT(&PyType_Type, 0) "complex", .tp_as_number = &complex_number};

int PyErr_WarnEx(PyObject *c, const char *t, Py_ssize_t l) { return 0; }
int PyErr_WarnFormat(PyObject *c, Py_ssize_t l, const char *f, ...) { return 0; }
int PyErr_ResourceWarning(PyObject *s, Py_ssize_t l, const char *f, ...) { return 0; }
int PyErr_WarnExplicitObject(PyObject *c, PyObject *m, PyObject *f, int l, PyObject *o, PyObject *r) { return 0; }
void PyErr_FormatUnraisable(const char *f, ...) { PyErr_Clear(); }
void PyErr_WriteUnraisable(PyObject *o) { PyErr_Clear(); }
void _PyErr_WarnUnawaitedCoroutine(PyObject *c) {}
int _PyErr_CheckSignalsTstate(PyThreadState *t) { return 0; }
int PyErr_CheckSignals(void) { return 0; }

void _Py_NO_RETURN _Py_FatalErrorFunc(const char *f, const char *m) { __builtin_trap(); }
void _Py_NO_RETURN _Py_FatalErrorFormat(const char *f, const char *m, ...) { __builtin_trap(); }
void _Py_NO_RETURN _PyObject_AssertFailed(PyObject *o, const char *e, const char *m, const char *f, int l, const char *n) { __builtin_trap(); }
void _PyObject_Dump(PyObject *o) {}
void PyObject_Dump(PyObject *o) {}
void _PyErr_PrintEx(PyThreadState *t, int s) { PyErr_Clear(); }
void PyErr_PrintEx(int s) { PyErr_Clear(); }
void PyErr_Print(void) { PyErr_Clear(); }
int _Py_Finalize(_PyRuntimeState *r) { return 0; }
void _Py_NO_RETURN Py_Exit(int s) { __builtin_trap(); }
int _Py_DisplaySourceLine(PyObject *f, PyObject *n, int l, int i, int *t, PyObject **line) { return 0; }
PyObject *_PyEval_GetFrameLocals(void) { return unsupported("dir() without an argument"); }
void _PyErr_Print(PyThreadState *t) { PyErr_Clear(); }
int _PyErr_WarnFormat(PyObject *s, PyObject *c, Py_ssize_t l, const char *f, ...) { return 0; }
void PySys_WriteStderr(const char *f, ...) {}
void PySys_FormatStderr(const char *f, ...) {}
