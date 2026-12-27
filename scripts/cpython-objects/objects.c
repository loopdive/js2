/*
 * What js2 needs beside CPython's own source: a start without an interpreter, and calls with numbers and texts.
 * `replacements.c` holds what stands in for the parts of CPython that no compiled program runs.
 */
#include <Python.h>
#include "pycore_ceval.h"
#include "pycore_critical_section.h"
#include "pycore_dtoa.h"
#include "pycore_floatobject.h"
#include "pycore_gc.h"
#include "pycore_initconfig.h"
#include "pycore_interp.h"
#include "pycore_long.h"
#include "pycore_object.h"
#include "pycore_pyerrors.h"
#include "pycore_pylifecycle.h"
#include "pycore_pystate.h"
#include "pycore_runtime.h"
#include "pycore_stackref.h"
#include "pycore_typeobject.h"
#include "pycore_unicodeobject.h"

#define JS2_API(name) __attribute__((export_name(#name))) name

/* Base types first. An entry is null in a program that reaches the type in no other way: joining sees to that. */
extern PyTypeObject *js2_types[];
extern const int js2_type_count;
extern PyTypeObject *js2_exceptions[];
extern const int js2_exception_count;
extern PyMethodDef js2_functions[];

static void
require(int condition)
{
    if (!condition) __builtin_trap();
}

static void
require_ok(PyStatus status)
{
    require(!PyStatus_Exception(status));
}

static void
prepare(PyInterpreterState *interp, PyTypeObject **types, int count)
{
    for (int index = 0; index < count; index++)
        if (types[index] != NULL) require(_PyStaticType_InitBuiltin(interp, types[index]) == 0);
}

/* The steps of `pycore_create_interpreter` and `pycore_interp_init` that objects need. */
void
JS2_API(js2_start)(void)
{
    _PyRuntimeState *runtime = &_PyRuntime;
    require(PyThread_tss_create(&runtime->autoTSSkey) == 0);
    require(PyThread_tss_create(&runtime->trashTSSkey) == 0);
    runtime->main_thread = PyThread_get_thread_ident();
    runtime->_initialized = 1;
    require_ok(_PyInterpreterState_Enable(runtime));

    PyInterpreterState *interp;
    require_ok(_PyInterpreterState_New(NULL, &interp));
    interp->_ready = 1;
    interp->feature_flags = Py_RTFLAGS_USE_MAIN_OBMALLOC;
    require_ok(_PyGILState_Init(interp));
    PyThreadState *thread = _PyThreadState_New(interp, _PyThreadState_WHENCE_INIT);
    require(thread != NULL);
    runtime->main_tstate = thread;
    _PyThreadState_Bind(thread);
    _PyEval_InitGIL(thread, 1);
    _Py_InitializeRecursionLimits(thread);

    interp->long_state.max_str_digits = _PY_LONG_DEFAULT_MAX_STR_DIGITS;
    _PyFloat_InitState(interp);
    require_ok(_PyUnicode_InitGlobalObjects(interp));
    _PyUnicode_InitState(interp);
    _Py_GetConstant_Init();
    require_ok(_PyDtoa_Init(interp));
    require_ok(_PyGC_Init(interp));
    prepare(interp, js2_types, js2_type_count);
    prepare(interp, js2_exceptions, js2_exception_count);
}

/* A collection runs where the program makes a container, since no interpreter asks for the one that is due. */
static void
collect_if_due(void)
{
    PyThreadState *thread = _PyThreadState_GET();
    if (_Py_eval_breaker_bit_is_set(thread, _PY_GC_SCHEDULED_BIT)) {
        _Py_unset_eval_breaker_bit(thread, _PY_GC_SCHEDULED_BIT);
        _Py_RunGC(thread);
    }
}

PyObject *
JS2_API(js2_list)(int length)
{
    collect_if_due();
    return PyList_New(length);
}

PyObject *
JS2_API(js2_dict)(void)
{
    collect_if_due();
    return PyDict_New();
}

/* `number` has no fraction and is exact. */
PyObject *
JS2_API(js2_int)(double number)
{
    return PyLong_FromLongLong((long long)number);
}

static void
expected(const char *type, PyObject *object)
{
    PyErr_Format(PyExc_TypeError, "expected %s, got %T", type, object);
}

/* A number of the program is exact up to there. */
#define MAX_INT 9007199254740991

/* NaN with an exception for an object that is no such number. A bool is none: its text is another one. */
double
JS2_API(js2_as_int)(PyObject *object)
{
    if (!PyLong_CheckExact(object)) return expected("int", object), Py_NAN;
    int overflow;
    long long number = PyLong_AsLongLongAndOverflow(object, &overflow);
    if (overflow || number > MAX_INT || number < -MAX_INT) {
        PyErr_SetString(PyExc_OverflowError, "an integer beyond 2**53 - 1 does not fit a value of type int");
        return Py_NAN;
    }
    return (double)number;
}

/*
 * Integers of any length, as the program calculates with them: a number up to MAX_INT, else a NaN whose low half is the
 * address of a PyLong. It holds a reference. After an exception that address is null.
 */
typedef union {
    double number;
    struct { PyObject *object; unsigned mark; } address;
} Integer;

#define IS_LONG(number) ((number) != (number))

static PyObject *
long_of(double number)
{
    return ((Integer){.number = number}).address.object;
}

/* The object, whose reference this takes, as such an integer. */
static double
integer_of(PyObject *object)
{
    if (object != NULL) {
        int overflow;
        long long number = PyLong_AsLongLongAndOverflow(object, &overflow);
        if (!overflow && number <= MAX_INT && number >= -MAX_INT) {
            Py_DECREF(object);
            return (double)number;
        }
    }
    return ((Integer){.address = {object, 0x7ff80000}}).number;
}

void
JS2_API(js2_retain_integer)(double number)
{
    if (IS_LONG(number)) Py_XINCREF(long_of(number));
}

void
JS2_API(js2_release_integer)(double number)
{
    if (IS_LONG(number)) Py_XDECREF(long_of(number));
}

PyObject *
JS2_API(js2_object_of_integer)(double number)
{
    return IS_LONG(number) ? Py_NewRef(long_of(number)) : PyLong_FromLongLong((long long)number);
}

static double
calculated(binaryfunc operation, double left, double right)
{
    PyObject *a = js2_object_of_integer(left);
    PyObject *b = js2_object_of_integer(right);
    PyObject *result = operation(a, b);
    Py_DECREF(a);
    Py_DECREF(b);
    return integer_of(result);
}

#define INTEGER_OPERATION(name, slot)                                      \
    double JS2_API(name)(double left, double right)                        \
    {                                                                      \
        return calculated(PyLong_Type.tp_as_number->slot, left, right);    \
    }

INTEGER_OPERATION(js2_add, nb_add)
INTEGER_OPERATION(js2_subtract, nb_subtract)
INTEGER_OPERATION(js2_multiply, nb_multiply)
INTEGER_OPERATION(js2_floor_divide, nb_floor_divide)
INTEGER_OPERATION(js2_remainder, nb_remainder)
INTEGER_OPERATION(js2_and, nb_and)
INTEGER_OPERATION(js2_or, nb_or)
INTEGER_OPERATION(js2_xor, nb_xor)
INTEGER_OPERATION(js2_shift_left, nb_lshift)
INTEGER_OPERATION(js2_shift_right, nb_rshift)

/* NaN with an exception for another object, also for an int, whose text is another one. */
double
JS2_API(js2_as_float)(PyObject *object)
{
    if (!PyFloat_Check(object)) return expected("float", object), Py_NAN;
    return PyFloat_AS_DOUBLE(object);
}

/* -1 with an exception for another object. */
int
JS2_API(js2_as_bool)(PyObject *object)
{
    if (!PyBool_Check(object)) return expected("bool", object), -1;
    return object == Py_True;
}

PyObject *
JS2_API(js2_bool)(int truth)
{
    return truth ? Py_True : Py_False;
}

PyObject *
JS2_API(js2_none)(void)
{
    return Py_None;
}

/* A text crosses as UTF-16, in a buffer that only the next text overwrites. */
static uint16_t *units;
static Py_ssize_t capacity;

uint16_t *
JS2_API(js2_units)(Py_ssize_t length)
{
    if (length > capacity) {
        uint16_t *larger = PyMem_RawRealloc(units, length * sizeof(uint16_t));
        require(larger != NULL);
        units = larger;
        capacity = length;
    }
    return units;
}

/* The str of the first `length` units. */
PyObject *
JS2_API(js2_text)(Py_ssize_t length)
{
    Py_ssize_t written = 0;
    Py_UCS4 *characters = PyMem_New(Py_UCS4, length);
    if (characters == NULL) return PyErr_NoMemory();
    for (Py_ssize_t index = 0; index < length; index++) {
        Py_UCS4 character = units[index];
        if (Py_UNICODE_IS_HIGH_SURROGATE(character) && index + 1 < length && Py_UNICODE_IS_LOW_SURROGATE(units[index + 1]))
            character = Py_UNICODE_JOIN_SURROGATES(character, units[++index]);
        characters[written++] = character;
    }
    PyObject *text = PyUnicode_FromKindAndData(PyUnicode_4BYTE_KIND, characters, written);
    PyMem_Free(characters);
    return text;
}

/*
 * Fills the buffer with a str and answers its length, or -1 with an exception for another object. Half of a pair cannot
 * be written, nor told from a character that takes two units: encoding it raises Python's own error.
 */
Py_ssize_t
JS2_API(js2_as_text)(PyObject *text)
{
    if (!PyUnicode_Check(text)) return expected("str", text), -1;
    Py_ssize_t length = PyUnicode_GET_LENGTH(text), written = 0;
    int kind = PyUnicode_KIND(text);
    const void *data = PyUnicode_DATA(text);
    js2_units(kind == PyUnicode_4BYTE_KIND ? 2 * length : length);
    for (Py_ssize_t index = 0; index < length; index++) {
        Py_UCS4 character = PyUnicode_READ(kind, data, index);
        if (Py_UNICODE_IS_SURROGATE(character)) {
            Py_XDECREF(PyUnicode_AsUTF8String(text));
            return -1;
        }
        if (character > 0xffff) {
            units[written++] = Py_UNICODE_HIGH_SURROGATE(character);
            character = Py_UNICODE_LOW_SURROGATE(character);
        }
        units[written++] = (uint16_t)character;
    }
    return written;
}

/* The arguments of the next call, which takes them before any other code runs. Those with a name come last. */
#define MAX_ARGUMENTS 64
__attribute__((used)) const int js2_max_arguments = MAX_ARGUMENTS;
static PyObject *arguments[MAX_ARGUMENTS];

/* Takes `count` values out of `iterable`, which `js2_unpacked` gives to the caller. Answers -1 with an exception. */
int
JS2_API(js2_unpack)(PyObject *iterable, int count)
{
    _PyStackRef values[MAX_ARGUMENTS];
    if (!_PyEval_UnpackIterableStackRef(_PyThreadState_GET(), iterable, count, -1, values + count)) return -1;
    for (int index = 0; index < count; index++)
        arguments[index] = PyStackRef_AsPyObjectSteal(values[count - 1 - index]);
    return 0;
}

PyObject *
JS2_API(js2_unpacked)(int index)
{
    return arguments[index];
}

void
JS2_API(js2_argument)(int place, PyObject *argument)
{
    arguments[place] = argument;
}

/* `names`: a tuple with the names of the last arguments, or null. */
PyObject *
JS2_API(js2_call)(PyObject *callee, int count, PyObject *names)
{
    PyObject *given[MAX_ARGUMENTS];
    memcpy(given, arguments, sizeof(given));
    collect_if_due();
    return PyObject_Vectorcall(callee, given, count, names);
}

/* The first argument is the object. */
PyObject *
JS2_API(js2_call_method)(PyObject *name, int count, PyObject *names)
{
    PyObject *given[MAX_ARGUMENTS];
    memcpy(given, arguments, sizeof(given));
    collect_if_due();
    return PyObject_VectorcallMethod(name, given, count, names);
}

/* The built-in function or type `name`. The program holds it from its start. */
PyObject *
JS2_API(js2_builtin)(PyObject *name)
{
    for (PyMethodDef *method = js2_functions; method->ml_name != NULL; method++)
        if (PyUnicode_EqualToUTF8(name, method->ml_name)) return PyCFunction_New(method, NULL);
    for (int index = 0; index < js2_type_count; index++)
        if (js2_types[index] != NULL && PyUnicode_EqualToUTF8(name, js2_types[index]->tp_name))
            return Py_NewRef(js2_types[index]);
    __builtin_trap();
}

PyObject *
JS2_API(js2_contains)(PyObject *container, PyObject *element, int is_negated)
{
    int found = PySequence_Contains(container, element);
    return found < 0 ? NULL : js2_bool(found != is_negated);
}

/* Null at the end and after an exception, which `js2_has_failed` tells apart. */
PyObject *
JS2_API(js2_next)(PyObject *iterator)
{
    return PyIter_Next(iterator);
}

int
JS2_API(js2_has_failed)(void)
{
    return PyErr_Occurred() != NULL;
}

/* The pending exception, whose class and text the program raises in its own way. */
static PyObject *caught;

PyObject *
JS2_API(js2_failure)(void)
{
    Py_XSETREF(caught, PyErr_GetRaisedException());
    return PyUnicode_FromString(Py_TYPE(caught)->tp_name);
}

PyObject *
JS2_API(js2_failure_text)(void)
{
    return PyObject_Str(caught);
}
