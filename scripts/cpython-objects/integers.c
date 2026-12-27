/*
 * Integers of any length, as the program calculates with them: a number up to MAX_INT, else a NaN whose low half is the
 * address of a PyLong. It holds a reference. After an exception that address is null.
 *
 * CPython's own code calculates. It is part of this file, because its functions are static; what else of CPython they
 * need comes from `libpython` in `objects.wasm` and from `alone.c` in `integers.wasm`.
 */
#include "Objects/longobject.c"
#include "integers.h"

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

/* `number` has no fraction and is exact. */
PyObject *
JS2_API(js2_int)(double number)
{
    return PyLong_FromLongLong((long long)number);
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
    return IS_LONG(number) ? Py_NewRef(long_of(number)) : js2_int(number);
}

static PyObject *
applied(binaryfunc operation, double left, double right)
{
    PyObject *a = js2_object_of_integer(left);
    PyObject *b = js2_object_of_integer(right);
    PyObject *result = operation(a, b);
    Py_DECREF(a);
    Py_DECREF(b);
    return result;
}

#define INTEGER_OPERATION(name, operation)          \
    double JS2_API(name)(double left, double right) \
    {                                               \
        return integer_of(applied(operation, left, right)); \
    }

INTEGER_OPERATION(js2_add, long_add_method)
INTEGER_OPERATION(js2_subtract, long_sub_method)
INTEGER_OPERATION(js2_multiply, long_mul_method)
INTEGER_OPERATION(js2_floor_divide, long_div)
INTEGER_OPERATION(js2_remainder, long_mod)
INTEGER_OPERATION(js2_and, long_and)
INTEGER_OPERATION(js2_or, long_or)
INTEGER_OPERATION(js2_xor, long_xor)
INTEGER_OPERATION(js2_shift_left, long_lshift_method)
INTEGER_OPERATION(js2_shift_right, long_rshift)

/* `left / right` */
double
JS2_API(js2_divide)(double left, double right)
{
    PyObject *quotient = applied(long_true_divide, left, right);
    if (quotient == NULL) return Py_NAN;
    double number = PyFloat_AS_DOUBLE(quotient);
    Py_DECREF(quotient);
    return number;
}

/* Below zero, zero or above, as `left - right`. */
double
JS2_API(js2_compare)(double left, double right)
{
    PyObject *a = js2_object_of_integer(left);
    PyObject *b = js2_object_of_integer(right);
    Py_ssize_t difference = long_compare((PyLongObject *)a, (PyLongObject *)b);
    Py_DECREF(a);
    Py_DECREF(b);
    return difference;
}

/* The nearest number to a long integer. */
double
JS2_API(js2_float_of_integer)(double number)
{
    return PyLong_AsDouble(long_of(number));
}

/* The digits of a long integer, as a str. */
PyObject *
JS2_API(js2_text_of_integer)(double number)
{
    return long_to_decimal_string(long_of(number));
}
