/*
 * What `integers.c` needs of CPython, for programs that have no other objects: memory, exceptions with a class and a
 * text, the str of digits and the float of a quotient. The small file `integers.wasm` has this in place of `libpython`.
 */
#include <Python.h>
#include "pycore_interp.h"
#include "pycore_long.h"
#include "pycore_object.h"
#include "pycore_pystate.h"
#include "integers.h"

_PyRuntimeState _PyRuntime;
static PyThreadState thread = {.interp = &_PyRuntime._main_interpreter};
_Py_thread_local PyThreadState *_Py_tss_tstate = &thread;

void
JS2_API(js2_start)(void)
{
    thread.interp->long_state.max_str_digits = _PY_LONG_DEFAULT_MAX_STR_DIGITS;
    for (int index = 0; index < _PY_NSMALLNEGINTS + _PY_NSMALLPOSINTS; index++) {
        int value = index - _PY_NSMALLNEGINTS;
        _PyLong_SMALL_INTS[index] = (PyLongObject)_PyLong_DIGIT_INIT(value);
    }
}

void *PyObject_Malloc(size_t size) { return malloc(size); }
void PyObject_Free(void *memory) { free(memory); }

static void release(PyObject *object) { free(object); }
PyTypeObject PyUnicode_Type = {PyVarObject_HEAD_INIT(NULL, 0) "str", .tp_flags = Py_TPFLAGS_UNICODE_SUBCLASS, .tp_dealloc = release};
PyTypeObject PyFloat_Type = {PyVarObject_HEAD_INIT(NULL, 0) "float", .tp_dealloc = release};

void _Py_NewReference(PyObject *object) { object->ob_refcnt = 1; }
void _Py_Dealloc(PyObject *object) { Py_TYPE(object)->tp_dealloc(object); }
void JS2_API(Py_IncRef)(PyObject *object) { Py_XINCREF(object); }
void JS2_API(Py_DecRef)(PyObject *object) { Py_XDECREF(object); }

static PyObject none = {.ob_refcnt = _Py_IMMORTAL_INITIAL_REFCNT};
PyObject *JS2_API(js2_none)(void) { return &none; }

/* A new object of `size` bytes. No program can go on without memory. */
static PyObject *
allocated(size_t size, PyTypeObject *type)
{
    PyObject *object = malloc(size);
    if (object == NULL) __builtin_trap();
    _Py_NewReference(object);
    Py_SET_TYPE(object, type);
    return object;
}

PyObject *
PyFloat_FromDouble(double number)
{
    PyFloatObject *object = (PyFloatObject *)allocated(sizeof(PyFloatObject), &PyFloat_Type);
    object->ob_fval = number;
    return (PyObject *)object;
}

/* Digits and messages are ASCII. */
PyObject *
PyUnicode_New(Py_ssize_t length, Py_UCS4 highest)
{
    PyASCIIObject *text = (PyASCIIObject *)allocated(sizeof(PyASCIIObject) + length + 1, &PyUnicode_Type);
    text->length = length;
    memset(&text->state, 0, sizeof(text->state));
    text->state.kind = PyUnicode_1BYTE_KIND;
    text->state.compact = text->state.ascii = 1;
    return (PyObject *)text;
}

static PyObject *
text_of(const char *characters)
{
    size_t length = strlen(characters);
    PyObject *text = PyUnicode_New(length, 127);
    memcpy(PyUnicode_DATA(text), characters, length);
    return text;
}

/* A text crosses as UTF-16. None is longer than the digits that Python writes. */
static uint16_t units[_PY_LONG_DEFAULT_MAX_STR_DIGITS + 1];

uint16_t *JS2_API(js2_units)(Py_ssize_t length) { return units; }

Py_ssize_t
JS2_API(js2_as_text)(PyObject *text)
{
    Py_ssize_t length = PyUnicode_GET_LENGTH(text);
    for (Py_ssize_t index = 0; index < length; index++) units[index] = PyUnicode_1BYTE_DATA(text)[index];
    return length;
}

/* An exception class is its name. */
#define EXCEPTION(name) PyObject *PyExc_##name = (PyObject *)#name;
EXCEPTION(MemoryError)
EXCEPTION(NotImplementedError)
EXCEPTION(OverflowError)
EXCEPTION(TypeError)
EXCEPTION(ValueError)
EXCEPTION(ZeroDivisionError)

static PyObject *failed;
static const char *message;

void PyErr_SetString(PyObject *exception, const char *text) { failed = exception; message = text; }
PyObject *PyErr_NoMemory(void) { PyErr_SetString(PyExc_MemoryError, ""); return NULL; }
PyObject *PyErr_Occurred(void) { return failed; }
int PyErr_ExceptionMatches(PyObject *exception) { return failed == exception; }
void PyErr_Clear(void) { failed = NULL; }
int PyErr_CheckSignals(void) { return 0; }

#define TEXT_OF(number) #number
#define TOO_MANY_DIGITS(most) \
    "Exceeds the limit (" TEXT_OF(most) " digits) for integer string conversion; use sys.set_int_max_str_digits() to increase the limit"

/* The one message with a number in it is about the digits that Python writes. */
PyObject *
PyErr_Format(PyObject *exception, const char *format, ...)
{
    PyErr_SetString(exception, TOO_MANY_DIGITS(_PY_LONG_DEFAULT_MAX_STR_DIGITS));
    return NULL;
}

/* Python calculates with thousands of digits in a module of its own. */
PyObject *
PyImport_ImportModule(const char *name)
{
    PyErr_SetString(PyExc_NotImplementedError, "an import is not supported in a compiled program");
    return NULL;
}

int JS2_API(js2_has_failed)(void) { return failed != NULL; }

/* The class of the pending exception, which the program raises in its own way. */
PyObject *
JS2_API(js2_failure)(void)
{
    PyObject *name = text_of((const char *)failed);
    failed = NULL;
    return name;
}

PyObject *JS2_API(js2_failure_text)(void) { return text_of(message); }
