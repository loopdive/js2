// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include <assert.h>
#include <errno.h>
#include <math.h>

typedef struct { double real, imag; } Py_complex;
#define Py_INFINITY INFINITY
#define Py_NAN NAN
#include "arithmetic.h"

// Mixed arithmetic must not introduce a spurious imaginary zero.
#define MIXED(op) (leftReal ? _Py_rc_##op(x, b) : rightReal ? _Py_cr_##op(a, u) : _Py_c_##op(a, b))
static Py_complex result;

#ifdef JS2_RUNTIME
static inline __attribute__((always_inline))
#else
__attribute__((export_name("calculate")))
#endif
int calculate(int op, int leftReal, int rightReal, double x, double y, double u, double v) {
    Py_complex a = {x, y}, b = {u, v};
    errno = 0;
    switch (op) {
        case '+': result = MIXED(sum); break;
        case '-': result = MIXED(diff); break;
        case '*': result = MIXED(prod); break;
        case '/': result = MIXED(quot); break;
        case '^':
            if (v == 0 && u == floor(u) && fabs(u) <= 100) {
                result = c_powi(a, (long)u);
                _Py_ADJUST_ERANGE2(result.real, result.imag);
            } else {
                result = _Py_c_pow(a, b);
            }
            break;
        case '|': result = (Py_complex){_Py_c_abs(a), 0}; break;
        default: __builtin_trap();
    }
    return errno == EDOM ? 1 : errno == ERANGE ? 2 : 0;
}
#ifdef JS2_RUNTIME
// Distinct roots let the linker omit uncalled operations and their libm dependencies.
#define OP(name, code) \
    int complex_##name(int leftReal, int rightReal, double x, double y, double u, double v) { \
        return calculate(code, leftReal, rightReal, x, y, u, v); \
    }
OP(add, '+')
OP(sub, '-')
OP(mul, '*')
OP(div, '/')
OP(pow, '^')
OP(abs, '|')
double complex_real(void) { return result.real; }
double complex_imag(void) { return result.imag; }
#else
__attribute__((export_name("real"))) double real(void) { return result.real; }
__attribute__((export_name("imag"))) double imag(void) { return result.imag; }
#endif
