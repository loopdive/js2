/* NumPy 2.5.3, Copyright (c) 2005-2025, NumPy Developers. Licence: LICENSE.txt. Made by scripts/numpy/vendor.py. */
typedef long intptr_t;
typedef long unsigned int size_t;
double acos(double);
double acosh(double);
double asin(double);
double asinh(double);
double atan(double);
double atan2(double, double);
double atanh(double);
double cbrt(double);
double ceil(double);
double copysign(double, double);
double cosh(double);
double exp(double);
double exp2(double);
double expm1(double);
double fabs(double);
double floor(double);
double fmax(double, double);
double fmin(double, double);
double fmod(double, double);
double log(double);
double log10(double);
double log1p(double);
double log2(double);
double pow(double, double);
double rint(double);
double sinh(double);
double sqrt(double);
double tan(double);
double trunc(double);
typedef struct { int quot, rem; } div_t;
div_t div (int, int);
typedef intptr_t Py_intptr_t;
typedef Py_intptr_t Py_ssize_t;
typedef Py_ssize_t npy_intp;
typedef size_t npy_uintp;
typedef long long npy_longlong;
typedef unsigned long long npy_ulonglong;
typedef unsigned char npy_bool;
typedef double npy_double;
int npy_clear_floatstatus_barrier(char*);
void npy_set_floatstatus_divbyzero(void);
void npy_set_floatstatus_overflow(void);
static inline double npy_log2(double x)
{
    return log2(x);
}
static inline double npy_atan2(double y, double x)
{
    return atan2(y, x);
}
static inline npy_double npy_tan(npy_double x)
{
    return tan(x);
}
static inline npy_double
npy_remainder(npy_double a, npy_double b)
{
    npy_double mod;
    if (__builtin_expect(!!(!b), 0) ||
        __builtin_expect(!!(0 && sizeof(npy_double) == sizeof(long double) && ((__builtin_isnan(a)) || (__builtin_isnan(b)))), 0)) {
        return fmod(a, b);
    }
    npy_divmod(a, b, &mod);
    return mod;
}
static inline npy_double
npy_floor_divide(npy_double a, npy_double b) {
    npy_double div, mod;
    if (__builtin_expect(!!(!b), 0) ||
        __builtin_expect(!!(0 && sizeof(npy_double) == sizeof(long double) && ((__builtin_isnan(a)) || (__builtin_isnan(b)))), 0)) {
        return a / b;
    }
    div = npy_divmod(a, b, &mod);
    return div;
}
static inline npy_double
npy_divmod(npy_double a, npy_double b, npy_double *modulus)
{
    npy_double div, mod, floordiv;
    mod = fmod(a, b);
    if (__builtin_expect(!!(!b), 0)) {
        *modulus = mod;
        return a / b;
    }
    div = (a - mod) / b;
    if (mod) {
        if ((__builtin_isless(b, (npy_double)0)) != (__builtin_isless(mod, (npy_double)0))) {
            mod += b;
            div -= 1.0;
        }
    }
    else {
        mod = copysign(0, b);
    }
    if (div) {
        floordiv = floor(div);
        if ((__builtin_isgreater(div - floordiv, 0.5)))
            floordiv += 1.0;
    }
    else {
        floordiv = copysign(0, a/b);
    }
    *modulus = mod;
    return floordiv;
}
static inline npy_ulonglong
npy_gcdull(npy_ulonglong a, npy_ulonglong b)
{
    npy_ulonglong c;
    while (a != 0) {
        c = a;
        a = b%a;
        b = c;
    }
    return b;
}
static inline npy_ulonglong
npy_lcmull(npy_ulonglong a, npy_ulonglong b)
{
    npy_ulonglong gcd = npy_gcdull(a, b);
    return gcd == 0 ? 0 : a / gcd * b;
}
static inline npy_longlong
npy_gcdll(npy_longlong a, npy_longlong b)
{
    npy_ulonglong a_abs = a < 0 ? (npy_ulonglong)(0) - (npy_ulonglong)a : (npy_ulonglong)a;
    npy_ulonglong b_abs = b < 0 ? (npy_ulonglong)(0) - (npy_ulonglong)b : (npy_ulonglong)b;
    return (npy_longlong)npy_gcdull(a_abs, b_abs);
}
static inline npy_longlong
npy_lcmll(npy_longlong a, npy_longlong b)
{
    npy_ulonglong a_abs = a < 0 ? (npy_ulonglong)(0) - (npy_ulonglong)a : (npy_ulonglong)a;
    npy_ulonglong b_abs = b < 0 ? (npy_ulonglong)(0) - (npy_ulonglong)b : (npy_ulonglong)b;
    return (npy_longlong)npy_lcmull(a_abs, b_abs);
}
static inline npy_longlong
npy_lshiftll(npy_longlong a, npy_longlong b)
{
    if (__builtin_expect(!!((size_t)b < sizeof(a) * 8), 1)) {
        return a << b;
    }
    else {
        return 0;
    }
}
static inline npy_longlong
npy_rshiftll(npy_longlong a, npy_longlong b)
{
    if (__builtin_expect(!!((size_t)b < sizeof(a) * 8), 1)) {
        return a >> b;
    }
    else if (a < 0) {
        return (npy_longlong)-1;
    }
    else {
        return 0;
    }
}
static inline npy_double
DOUBLE_pairwise_sum(char *a, npy_intp n, npy_intp stride)
{
    if (n < 8) {
        npy_intp i;
        npy_double res = -0.0;
        for (i = 0; i < n; i++) {
            res += (*((npy_double*)(a + i * stride)));
        }
        return res;
    }
    else if (n <= 128) {
        npy_intp i;
        npy_double r[8], res;
        r[0] = (*((npy_double *)(a + 0 * stride)));
        r[1] = (*((npy_double *)(a + 1 * stride)));
        r[2] = (*((npy_double *)(a + 2 * stride)));
        r[3] = (*((npy_double *)(a + 3 * stride)));
        r[4] = (*((npy_double *)(a + 4 * stride)));
        r[5] = (*((npy_double *)(a + 5 * stride)));
        r[6] = (*((npy_double *)(a + 6 * stride)));
        r[7] = (*((npy_double *)(a + 7 * stride)));
        for (i = 8; i < n - (n % 8); i += 8) {
                                                                                 ;
            r[0] += (*((npy_double *)(a + (i + 0) * stride)));
            r[1] += (*((npy_double *)(a + (i + 1) * stride)));
            r[2] += (*((npy_double *)(a + (i + 2) * stride)));
            r[3] += (*((npy_double *)(a + (i + 3) * stride)));
            r[4] += (*((npy_double *)(a + (i + 4) * stride)));
            r[5] += (*((npy_double *)(a + (i + 5) * stride)));
            r[6] += (*((npy_double *)(a + (i + 6) * stride)));
            r[7] += (*((npy_double *)(a + (i + 7) * stride)));
        }
        res = ((r[0] + r[1]) + (r[2] + r[3])) +
              ((r[4] + r[5]) + (r[6] + r[7]));
        for (; i < n; i++) {
            res += (*((npy_double *)(a + i * stride)));
        }
        return res;
    }
    else {
        npy_intp n2 = n / 2;
        n2 -= n2 % 8;
        return DOUBLE_pairwise_sum(a, n2, stride) +
               DOUBLE_pairwise_sum(a + n2 * stride, n - n2, stride);
    }
}
typedef double npyv_lanetype_f64;
static inline npy_uintp
abs_ptrdiff(char *a, char *b)
{
    return (a > b) ? (a - b) : (b - a);
}
static inline npy_longlong
_LONGLONG_squared_exponentiation_helper(npy_longlong base, npy_longlong exponent_two, int first_bit) {
   npy_longlong out = first_bit ? base : 1;
   while (exponent_two > 0) {
        base *= base;
        if (exponent_two & 1) {
            out *= base;
        }
        exponent_two >>= 1;
    }
   return out;
}
static inline npy_longlong
_LONGLONG_power_fast_path_helper(npy_longlong in1, npy_longlong in2, npy_longlong *op1) {
    if (in2 == 0 || in1 == 1) {
        *op1 = 1;
    }
    else if (in2 == 1) {
        *op1 = in1;
    }
    else if (in2 == 2) {
        *op1 = in1 * in1;
    }
    else {
        return 1;
    }
    return 0;
}
void
LONGLONG_power(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (steps[1]==0) {
        char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        if (in2 < 0) {
            npy_gil_error(PyExc_ValueError,
                            "Integers to negative integer powers are not allowed.");
            return;
        }
        int first_bit = in2 & 1;
        npy_longlong in2start = in2 >> 1;
        int fastop_exists = (in2 == 0) || (in2 == 1) || (in2 == 2);
        for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
            npy_longlong in1 = *(npy_longlong *)ip1;
            if (fastop_exists) {
                _LONGLONG_power_fast_path_helper(in1, in2, (npy_longlong *)op1);
            }
            else {
                *((npy_longlong *) op1) = _LONGLONG_squared_exponentiation_helper(in1, in2start, first_bit);
            }
        }
        return;
    }
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        npy_longlong in1 = *(npy_longlong *)ip1;
        npy_longlong in2 = *(npy_longlong *)ip2;
        if (in2 < 0) {
            npy_gil_error(PyExc_ValueError,
                            "Integers to negative integer powers are not allowed.");
            return;
        }
        if (_LONGLONG_power_fast_path_helper(in1, in2, (npy_longlong *)op1) != 0) {
            int first_bit = in2 & 1;
            in2 >>= 1;
            *((npy_longlong *) op1) = _LONGLONG_squared_exponentiation_helper(in1, in2, first_bit);
        }
    }
}
void
LONGLONG_gcd(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_longlong in1 = *(npy_longlong *)ip1;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        *((npy_longlong *)op1) = npy_gcdll(in1, in2);
    }
}
void
LONGLONG_lcm(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_longlong in1 = *(npy_longlong *)ip1;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        *((npy_longlong *)op1) = npy_lcmll(in1, in2);
    }
}
void
DOUBLE_logical_and(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_bool *)op1) = in1 && in2;
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void
DOUBLE_logical_or(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_bool *)op1) = in1 || in2;
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void
DOUBLE_logical_xor(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const int t1 = !!*(npy_double *)ip1;
        const int t2 = !!*(npy_double *)ip2;
        *((npy_bool *)op1) = (t1 != t2);
    }
}
void
DOUBLE_logical_not(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *((npy_bool *)op1) = !in1;
    }
}
void
DOUBLE_copysign(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_double *)op1)= copysign(in1, in2);
    }
}
void
DOUBLE_floor_divide(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_double *)op1) = npy_floor_divide(in1, in2);
    }
}
void
DOUBLE_remainder(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_double *) op1) = npy_remainder(in1, in2);
    }
}
void
DOUBLE_positive(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *((npy_double *)op1) = +in1;
    }
}
void
DOUBLE_sign(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *((npy_double *)op1) = in1 > 0 ? 1 : (in1 < 0 ? -1 : (in1 == 0 ? 0 : in1));
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_add
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    npy_intp len = dimensions[0];
    char *src0 = args[0], *src1 = args[1], *dst = args[2];
    npy_intp ssrc0 = steps[0], ssrc1 = steps[1], sdst = steps[2];
    if (ssrc0 == 0 && ssrc0 == sdst && src0 == dst) {
        *((npy_double*)src0) += DOUBLE_pairwise_sum(src1, len, ssrc1);
        return;
    }
    for (; len > 0; --len, src0 += ssrc0, src1 += ssrc1, dst += sdst) {
        const npy_double a = *((npy_double*)src0);
        const npy_double b = *((npy_double*)src1);
        *((npy_double*)dst) = a + b;
    }
}
void DOUBLE_subtract
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    npy_intp len = dimensions[0];
    char *src0 = args[0], *src1 = args[1], *dst = args[2];
    npy_intp ssrc0 = steps[0], ssrc1 = steps[1], sdst = steps[2];
    if (ssrc0 == 0 && ssrc0 == sdst && src0 == dst) {
        npy_double acc = *((npy_double*)src0);
        if (ssrc1 == sizeof(npy_double)) {
            for (; len > 0; --len, src1 += sizeof(npy_double)) {
                acc -= *(npy_double *)src1;
            }
        } else {
            for (; len > 0; --len, src1 += ssrc1) {
                acc -= *(npy_double *)src1;
            }
        }
        *((npy_double*)src0) = acc;
        return;
    }
    for (; len > 0; --len, src0 += ssrc0, src1 += ssrc1, dst += sdst) {
        const npy_double a = *((npy_double*)src0);
        const npy_double b = *((npy_double*)src1);
        *((npy_double*)dst) = a - b;
    }
}
void DOUBLE_multiply
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    npy_intp len = dimensions[0];
    char *src0 = args[0], *src1 = args[1], *dst = args[2];
    npy_intp ssrc0 = steps[0], ssrc1 = steps[1], sdst = steps[2];
    if (ssrc0 == 0 && ssrc0 == sdst && src0 == dst) {
        npy_double acc = *((npy_double*)src0);
        if (ssrc1 == sizeof(npy_double)) {
            for (; len > 0; --len, src1 += sizeof(npy_double)) {
                acc *= *(npy_double *)src1;
            }
        } else {
            for (; len > 0; --len, src1 += ssrc1) {
                acc *= *(npy_double *)src1;
            }
        }
        *((npy_double*)src0) = acc;
        return;
    }
    for (; len > 0; --len, src0 += ssrc0, src1 += ssrc1, dst += sdst) {
        const npy_double a = *((npy_double*)src0);
        const npy_double b = *((npy_double*)src1);
        *((npy_double*)dst) = a * b;
    }
}
void DOUBLE_divide
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    npy_intp len = dimensions[0];
    char *src0 = args[0], *src1 = args[1], *dst = args[2];
    npy_intp ssrc0 = steps[0], ssrc1 = steps[1], sdst = steps[2];
    if (ssrc0 == 0 && ssrc0 == sdst && src0 == dst) {
        npy_double acc = *((npy_double*)src0);
        if (ssrc1 == sizeof(npy_double)) {
            for (; len > 0; --len, src1 += sizeof(npy_double)) {
                acc /= *(npy_double *)src1;
            }
        } else {
            for (; len > 0; --len, src1 += ssrc1) {
                acc /= *(npy_double *)src1;
            }
        }
        *((npy_double*)src0) = acc;
        return;
    }
    for (; len > 0; --len, src0 += ssrc0, src1 += ssrc1, dst += sdst) {
        const npy_double a = *((npy_double*)src0);
        const npy_double b = *((npy_double*)src1);
        *((npy_double*)dst) = a / b;
    }
}
static inline  npy_longlong floor_div_LONGLONG(const npy_longlong n, const npy_longlong d)
{
    if (__builtin_expect(!!(d == 0 || (n == (-(9223372036854775807LL) - (1LL)) && d == -1)), 0)) {
        if (d == 0) {
            npy_set_floatstatus_divbyzero();
            return 0;
        }
        else {
            npy_set_floatstatus_overflow();
            return (-(9223372036854775807LL) - (1LL));
        }
    }
    npy_longlong r = n / d;
    if (((n > 0) != (d > 0)) && ((r * d) != n)) {
        r--;
    }
    return r;
}
void LONGLONG_divide
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (((void)0, (args[0] == args[2]) && (steps[0] == steps[2]) && (steps[0] == 0))) {
        char *iop1 = args[0]; npy_longlong io1 = *(npy_longlong *)iop1; char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) {
            io1 = floor_div_LONGLONG(io1, *(npy_longlong*)ip2);
        }
        *((npy_longlong *)iop1) = io1;
    }
    else {
        char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
            *((npy_longlong *)op1) = floor_div_LONGLONG(*(npy_longlong*)ip1, *(npy_longlong*)ip2);
        }
    }
}
void LONGLONG_positive
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong))) { if (args[0] == args[1]) { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = +in; } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = +in; } } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = +in; } } } while (0);
}
void LONGLONG_square
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong))) { if (args[0] == args[1]) { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in * in; } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in * in; } } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in * in; } } } while (0);
}
void LONGLONG_add
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (((void)0, (args[0] == args[2]) && (steps[0] == steps[2]) && (steps[0] == 0))) {
        do { char *iop1 = args[0]; npy_longlong io1 = *(npy_longlong *)iop1; if(((void)0, steps[1] == sizeof(npy_longlong))) { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_longlong in2 = *(npy_longlong *)ip2; io1 += in2; } } else { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_longlong in2 = *(npy_longlong *)ip2; io1 += in2; } }; *((npy_longlong *)iop1) = io1; } while (0);
    }
    else {
        do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 + in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 + in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 + in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)ip2; *out = in1 + in2; } } else { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 + in2; } } } else if ((steps[0] == sizeof(npy_longlong) && steps[1] == 0 && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)ip1; *out = in1 + in2; } } else { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in1 + in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 + in2; } } } while (0);
    }
}
void LONGLONG_subtract
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (((void)0, (args[0] == args[2]) && (steps[0] == steps[2]) && (steps[0] == 0))) {
        do { char *iop1 = args[0]; npy_longlong io1 = *(npy_longlong *)iop1; if(((void)0, steps[1] == sizeof(npy_longlong))) { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_longlong in2 = *(npy_longlong *)ip2; io1 -= in2; } } else { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_longlong in2 = *(npy_longlong *)ip2; io1 -= in2; } }; *((npy_longlong *)iop1) = io1; } while (0);
    }
    else {
        do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 - in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 - in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 - in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)ip2; *out = in1 - in2; } } else { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 - in2; } } } else if ((steps[0] == sizeof(npy_longlong) && steps[1] == 0 && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)ip1; *out = in1 - in2; } } else { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in1 - in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 - in2; } } } while (0);
    }
}
void LONGLONG_multiply
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (((void)0, (args[0] == args[2]) && (steps[0] == steps[2]) && (steps[0] == 0))) {
        do { char *iop1 = args[0]; npy_longlong io1 = *(npy_longlong *)iop1; if(((void)0, steps[1] == sizeof(npy_longlong))) { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_longlong in2 = *(npy_longlong *)ip2; io1 *= in2; } } else { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_longlong in2 = *(npy_longlong *)ip2; io1 *= in2; } }; *((npy_longlong *)iop1) = io1; } while (0);
    }
    else {
        do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 * in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 * in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 * in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)ip2; *out = in1 * in2; } } else { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 * in2; } } } else if ((steps[0] == sizeof(npy_longlong) && steps[1] == 0 && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)ip1; *out = in1 * in2; } } else { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in1 * in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = in1 * in2; } } } while (0);
    }
}
void LONGLONG_left_shift
(char **args, npy_intp const *dimensions, npy_intp const *steps,
                  void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_lshiftll(in1, in2); } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_lshiftll(in1, in2); } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_lshiftll(in1, in2); } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)ip2; *out = npy_lshiftll(in1, in2); } } else { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_lshiftll(in1, in2); } } } else if ((steps[0] == sizeof(npy_longlong) && steps[1] == 0 && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)ip1; *out = npy_lshiftll(in1, in2); } } else { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = npy_lshiftll(in1, in2); } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_lshiftll(in1, in2); } } } while (0);
}
void LONGLONG_right_shift
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_rshiftll(in1, in2); } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_rshiftll(in1, in2); } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_rshiftll(in1, in2); } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_longlong) && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)ip2; *out = npy_rshiftll(in1, in2); } } else { const npy_longlong in1 = *(npy_longlong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_rshiftll(in1, in2); } } } else if ((steps[0] == sizeof(npy_longlong) && steps[1] == 0 && steps[2] == sizeof(npy_longlong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)ip1; *out = npy_rshiftll(in1, in2); } } else { const npy_longlong in2 = *(npy_longlong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = npy_rshiftll(in1, in2); } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_longlong in1 = *(npy_longlong *)ip1; const npy_longlong in2 = *(npy_longlong *)ip2; npy_longlong *out = (npy_longlong *)op1; *out = npy_rshiftll(in1, in2); } } } while (0);
}
void ULONGLONG_bitwise_and
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (((void)0, (args[0] == args[2]) && (steps[0] == steps[2]) && (steps[0] == 0))) {
        do { char *iop1 = args[0]; npy_ulonglong io1 = *(npy_ulonglong *)iop1; if(((void)0, steps[1] == sizeof(npy_ulonglong))) { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; io1 &= in2; } } else { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; io1 &= in2; } }; *((npy_ulonglong *)iop1) = io1; } while (0);
    }
    else {
        do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 & in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 & in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 & in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)ip2; *out = in1 & in2; } } else { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 & in2; } } } else if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == 0 && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)ip1; *out = in1 & in2; } } else { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 & in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 & in2; } } } while (0);
    }
}
void ULONGLONG_bitwise_or
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (((void)0, (args[0] == args[2]) && (steps[0] == steps[2]) && (steps[0] == 0))) {
        do { char *iop1 = args[0]; npy_ulonglong io1 = *(npy_ulonglong *)iop1; if(((void)0, steps[1] == sizeof(npy_ulonglong))) { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; io1 |= in2; } } else { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; io1 |= in2; } }; *((npy_ulonglong *)iop1) = io1; } while (0);
    }
    else {
        do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 | in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 | in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 | in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)ip2; *out = in1 | in2; } } else { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 | in2; } } } else if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == 0 && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)ip1; *out = in1 | in2; } } else { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 | in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 | in2; } } } while (0);
    }
}
void ULONGLONG_bitwise_xor
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    if (((void)0, (args[0] == args[2]) && (steps[0] == steps[2]) && (steps[0] == 0))) {
        do { char *iop1 = args[0]; npy_ulonglong io1 = *(npy_ulonglong *)iop1; if(((void)0, steps[1] == sizeof(npy_ulonglong))) { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; io1 ^= in2; } } else { char *ip2 = args[1]; npy_intp is2 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip2 += is2) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; io1 ^= in2; } }; *((npy_ulonglong *)iop1) = io1; } while (0);
    }
    else {
        do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 ^ in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 ^ in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 ^ in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)ip2; *out = in1 ^ in2; } } else { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 ^ in2; } } } else if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == 0 && steps[2] == sizeof(npy_ulonglong))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)ip1; *out = in1 ^ in2; } } else { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 ^ in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_ulonglong *out = (npy_ulonglong *)op1; *out = in1 ^ in2; } } } while (0);
    }
}
void ULONGLONG_logical_and
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 && in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 && in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 && in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)ip2; *out = in1 && in2; } } else { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 && in2; } } } else if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == 0 && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)ip1; *out = in1 && in2; } } else { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)op1; *out = in1 && in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 && in2; } } } while (0);
}
void ULONGLONG_logical_or
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 || in2; } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 || in2; } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 || in2; } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)ip2; *out = in1 || in2; } } else { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 || in2; } } } else if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == 0 && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)ip1; *out = in1 || in2; } } else { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)op1; *out = in1 || in2; } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = in1 || in2; } } } while (0);
}
static inline  npy_bool ULONGLONG_logical_xor_(npy_ulonglong in1, npy_ulonglong in2)
{ return (!!in1) != (!!in2); }
void ULONGLONG_logical_xor
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[0]) == 0 && abs_ptrdiff(args[2], args[1]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = ULONGLONG_logical_xor_(in1, in2); } } else if (abs_ptrdiff(args[2], args[1]) == 0 && abs_ptrdiff(args[2], args[0]) >= 1024) { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = ULONGLONG_logical_xor_(in1, in2); } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = ULONGLONG_logical_xor_(in1, in2); } } } else if ((steps[0] == 0 && steps[1] == sizeof(npy_ulonglong) && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[1]) == 0) { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)ip2; *out = ULONGLONG_logical_xor_(in1, in2); } } else { const npy_ulonglong in1 = *(npy_ulonglong *)args[0]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = ULONGLONG_logical_xor_(in1, in2); } } } else if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == 0 && steps[2] == sizeof(npy_bool))) { if (abs_ptrdiff(args[2], args[0]) == 0) { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)ip1; *out = ULONGLONG_logical_xor_(in1, in2); } } else { const npy_ulonglong in2 = *(npy_ulonglong *)args[1]; char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)op1; *out = ULONGLONG_logical_xor_(in1, in2); } } } else { char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) { const npy_ulonglong in1 = *(npy_ulonglong *)ip1; const npy_ulonglong in2 = *(npy_ulonglong *)ip2; npy_bool *out = (npy_bool *)op1; *out = ULONGLONG_logical_xor_(in1, in2); } } } while (0);
}
void ULONGLONG_logical_not
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_bool))) { if (args[0] == args[1]) { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_ulonglong in = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)op1; *out = !in; } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_ulonglong in = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)op1; *out = !in; } } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_ulonglong in = *(npy_ulonglong *)ip1; npy_bool *out = (npy_bool *)op1; *out = !in; } } } while (0);
}
void ULONGLONG_invert
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_ulonglong) && steps[1] == sizeof(npy_ulonglong))) { if (args[0] == args[1]) { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_ulonglong in = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)op1; *out = ~in; } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_ulonglong in = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)op1; *out = ~in; } } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_ulonglong in = *(npy_ulonglong *)ip1; npy_ulonglong *out = (npy_ulonglong *)op1; *out = ~in; } } } while (0);
}
void LONGLONG_absolute
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong))) { if (args[0] == args[1]) { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = (in >= 0) ? in : -in; } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = (in >= 0) ? in : -in; } } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = (in >= 0) ? in : -in; } } } while (0);
}
void LONGLONG_sign
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    do { if ((steps[0] == sizeof(npy_longlong) && steps[1] == sizeof(npy_longlong))) { if (args[0] == args[1]) { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in > 0 ? 1 : (in < 0 ? -1 : 0); } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in > 0 ? 1 : (in < 0 ? -1 : 0); } } } else { char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) { const npy_longlong in = *(npy_longlong *)ip1; npy_longlong *out = (npy_longlong *)op1; *out = in > 0 ? 1 : (in < 0 ? -1 : 0); } } } while (0);
}
void LONGLONG_invert
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_invert(args, dimensions, steps, func);
}
void LONGLONG_logical_and
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_logical_and(args, dimensions, steps, func);
}
void LONGLONG_logical_or
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_logical_or(args, dimensions, steps, func);
}
void LONGLONG_logical_xor
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_logical_xor(args, dimensions, steps, func);
}
void LONGLONG_logical_not
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_logical_not(args, dimensions, steps, func);
}
void LONGLONG_bitwise_and
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_bitwise_and(args, dimensions, steps, func);
}
void LONGLONG_bitwise_or
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_bitwise_or(args, dimensions, steps, func);
}
void LONGLONG_bitwise_xor
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *func)
{
    ULONGLONG_bitwise_xor(args, dimensions, steps, func);
}
static inline void
run_binary_simd_equal_b8(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        npy_bool in1 = *((npy_bool *)ip1) != 0;
        npy_bool in2 = *((npy_bool *)ip2) != 0;
        *((npy_bool *)op1) = in1 == in2;
    }
}
static inline void
run_binary_simd_not_equal_b8(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        npy_bool in1 = *((npy_bool *)ip1) != 0;
        npy_bool in2 = *((npy_bool *)ip2) != 0;
        *((npy_bool *)op1) = in1 != in2;
    }
}
static inline void
run_binary_simd_less_b8(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        npy_bool in1 = *((npy_bool *)ip1) != 0;
        npy_bool in2 = *((npy_bool *)ip2) != 0;
        *((npy_bool *)op1) = in1 < in2;
    }
}
static inline void
run_binary_simd_less_equal_b8(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        npy_bool in1 = *((npy_bool *)ip1) != 0;
        npy_bool in2 = *((npy_bool *)ip2) != 0;
        *((npy_bool *)op1) = in1 <= in2;
    }
}
static inline void
run_binary_simd_equal_u64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_ulonglong in1 = *(npy_ulonglong *)ip1;
        const npy_ulonglong in2 = *(npy_ulonglong *)ip2;
        *((npy_bool *)op1) = in1 == in2;
    }
}
static inline void
run_binary_simd_not_equal_u64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_ulonglong in1 = *(npy_ulonglong *)ip1;
        const npy_ulonglong in2 = *(npy_ulonglong *)ip2;
        *((npy_bool *)op1) = in1 != in2;
    }
}
static inline void
run_binary_simd_less_s64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_longlong in1 = *(npy_longlong *)ip1;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        *((npy_bool *)op1) = in1 < in2;
    }
}
static inline void
run_binary_simd_less_equal_s64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_longlong in1 = *(npy_longlong *)ip1;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        *((npy_bool *)op1) = in1 <= in2;
    }
}
static inline void
run_binary_simd_equal_f64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_bool *)op1) = in1 == in2;
    }
}
static inline void
run_binary_simd_not_equal_f64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_bool *)op1) = in1 != in2;
    }
}
static inline void
run_binary_simd_less_f64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_bool *)op1) = in1 < in2;
    }
}
static inline void
run_binary_simd_less_equal_f64(char **args, npy_intp const *dimensions, npy_intp const *steps)
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_bool *)op1) = in1 <= in2;
    }
}
void LONGLONG_greater
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *nargs[3] = {args[1], args[0], args[2]};
    npy_intp nsteps[3] = {steps[1], steps[0], steps[2]};
    run_binary_simd_less_s64(nargs, dimensions, nsteps);
}
void LONGLONG_greater_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *nargs[3] = {args[1], args[0], args[2]};
    npy_intp nsteps[3] = {steps[1], steps[0], steps[2]};
    run_binary_simd_less_equal_s64(nargs, dimensions, nsteps);
}
void LONGLONG_less
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_less_s64(args, dimensions, steps);
}
void LONGLONG_less_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_less_equal_s64(args, dimensions, steps);
}
void LONGLONG_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_equal_u64(args, dimensions, steps);
}
void LONGLONG_not_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_not_equal_u64(args, dimensions, steps);
}
void BOOL_greater
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *nargs[3] = {args[1], args[0], args[2]};
    npy_intp nsteps[3] = {steps[1], steps[0], steps[2]};
    run_binary_simd_less_b8(nargs, dimensions, nsteps);
}
void BOOL_greater_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *nargs[3] = {args[1], args[0], args[2]};
    npy_intp nsteps[3] = {steps[1], steps[0], steps[2]};
    run_binary_simd_less_equal_b8(nargs, dimensions, nsteps);
}
void BOOL_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_equal_b8(args, dimensions, steps);
}
void BOOL_not_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_not_equal_b8(args, dimensions, steps);
}
void BOOL_less
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_less_b8(args, dimensions, steps);
}
void BOOL_less_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_less_equal_b8(args, dimensions, steps);
}
void DOUBLE_greater
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *nargs[3] = {args[1], args[0], args[2]};
    npy_intp nsteps[3] = {steps[1], steps[0], steps[2]};
    run_binary_simd_less_f64(nargs, dimensions, nsteps);
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_greater_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *nargs[3] = {args[1], args[0], args[2]};
    npy_intp nsteps[3] = {steps[1], steps[0], steps[2]};
    run_binary_simd_less_equal_f64(nargs, dimensions, nsteps);
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_equal_f64(args, dimensions, steps);
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_not_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_not_equal_f64(args, dimensions, steps);
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_less
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_less_f64(args, dimensions, steps);
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_less_equal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    run_binary_simd_less_equal_f64(args, dimensions, steps);
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_exp
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = exp(in1);
    }
}
void DOUBLE_log
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = log(in1);
    }
}
void LONGLONG_maximum
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2];
    npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2],
             len = dimensions[0];
    npy_intp i = 0;
    ip1 += is1 * i;
    ip2 += is2 * i;
    op1 += os1 * i;
    for (; i < len; ++i, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_longlong in1 = *(npy_longlong *)ip1;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        *((npy_longlong *)op1) = ((in1 > in2) ? in1 : in2);
    }
}
void LONGLONG_minimum
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2];
    npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2],
             len = dimensions[0];
    npy_intp i = 0;
    ip1 += is1 * i;
    ip2 += is2 * i;
    op1 += os1 * i;
    for (; i < len; ++i, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_longlong in1 = *(npy_longlong *)ip1;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        *((npy_longlong *)op1) = ((in1 < in2) ? in1 : in2);
    }
}
void DOUBLE_maximum
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2];
    npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2],
             len = dimensions[0];
    npy_intp i = 0;
    ip1 += is1 * i;
    ip2 += is2 * i;
    op1 += os1 * i;
    for (; i < len; ++i, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_double *)op1) = ((in1 >= in2 || (__builtin_isnan(in1))) ? in1 : in2);
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_minimum
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2];
    npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2],
             len = dimensions[0];
    npy_intp i = 0;
    ip1 += is1 * i;
    ip2 += is2 * i;
    op1 += os1 * i;
    for (; i < len; ++i, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_double *)op1) = ((in1 <= in2 || (__builtin_isnan(in1))) ? in1 : in2);
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_fmax
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2];
    npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2],
             len = dimensions[0];
    npy_intp i = 0;
    ip1 += is1 * i;
    ip2 += is2 * i;
    op1 += os1 * i;
    for (; i < len; ++i, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_double *)op1) = fmax(in1, in2);
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_fmin
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2];
    npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2],
             len = dimensions[0];
    npy_intp i = 0;
    ip1 += is1 * i;
    ip2 += is2 * i;
    op1 += os1 * i;
    for (; i < len; ++i, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *((npy_double *)op1) = fmin(in1, in2);
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void LONGLONG_remainder
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_longlong in1 = *(npy_longlong *)ip1;
        const npy_longlong in2 = *(npy_longlong *)ip2;
        if ((__builtin_expect(!!((1) ? ((in2 == 0) || ((in1 == (-(9223372036854775807LL) - (1LL))) && (in2 == -1))) : (in2 == 0)), 0) )) {
            do { if (__builtin_expect(!!(in2 == 0), 0)) { npy_set_floatstatus_divbyzero(); } } while (0);
            *((npy_longlong *)op1) = 0;
        } else{
            const npy_longlong rem = in1 % in2;
            if ((in1 > 0) == (in2 > 0) || rem == 0) {
                *((npy_longlong *)op1) = rem;
            }
            else {
                *((npy_longlong *)op1) = rem + in2;
            }
        }
    }
}
void DOUBLE_exp2
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = exp2(in1);
    }
}
void DOUBLE_log2
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = npy_log2(in1);
    }
}
void DOUBLE_log10
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = log10(in1);
    }
}
void DOUBLE_expm1
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = expm1(in1);
    }
}
void DOUBLE_log1p
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = log1p(in1);
    }
}
void DOUBLE_cbrt
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = cbrt(in1);
    }
}
void DOUBLE_tan
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = npy_tan(in1);
    }
}
void DOUBLE_arcsin
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = asin(in1);
    }
}
void DOUBLE_arccos
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = acos(in1);
    }
}
void DOUBLE_arctan
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = atan(in1);
    }
}
void DOUBLE_sinh
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = sinh(in1);
    }
}
void DOUBLE_cosh
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = cosh(in1);
    }
}
void DOUBLE_arcsinh
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = asinh(in1);
    }
}
void DOUBLE_arccosh
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = acosh(in1);
    }
}
void DOUBLE_arctanh
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *op1 = args[1]; npy_intp is1 = steps[0], os1 = steps[1]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        *(npy_double *)op1 = atanh(in1);
    }
}
void DOUBLE_power
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    int stride_zero = steps[1]==0;
    if (stride_zero) {
        char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i;
        const npy_double in2 = *(npy_double *)ip2;
        int fastop_found = 1;
        for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
            const npy_double in1 = *(npy_double *)ip1;
            if (in2 == -1.0) {
                *(npy_double *)op1 = 1.0 / in1;
            }
            else if (in2 == 0.0) {
                *(npy_double *)op1 = 1.0;
            }
            else if (in2 == 0.5) {
                *(npy_double *)op1 = sqrt(in1);
            }
            else if (in2 == 1.0) {
                *(npy_double *)op1 = in1;
            }
            else if (in2 == 2.0) {
                *(npy_double *)op1 = in1 * in1;
            }
            else {
                fastop_found = 0;
                break;
            }
        }
        if (fastop_found) {
            return;
        }
    }
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *(npy_double *)op1 = pow(in1, in2);
    }
}
void DOUBLE_arctan2
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDdata )
{
    char *ip1 = args[0], *ip2 = args[1], *op1 = args[2]; npy_intp is1 = steps[0], is2 = steps[1], os1 = steps[2]; npy_intp n = dimensions[0]; npy_intp i; for(i = 0; i < n; i++, ip1 += is1, ip2 += is2, op1 += os1) {
        const npy_double in1 = *(npy_double *)ip1;
        const npy_double in2 = *(npy_double *)ip2;
        *(npy_double *)op1 = npy_atan2(in1, in2);
    }
}
void LONGLONG_negative
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip = args[0], *op = args[1];
    npy_intp istep = steps[0], ostep = steps[1],
             len = dimensions[0];
    for (; len > 0; --len, ip += istep, op += ostep) {
        *((npy_longlong *)op) = (-*(const npy_longlong *)ip);
    }
}
void DOUBLE_negative
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    char *ip = args[0], *op = args[1];
    npy_intp istep = steps[0], ostep = steps[1],
             len = dimensions[0];
    for (; len > 0; --len, ip += istep, op += ostep) {
        *((npy_double *)op) = (-*(const npy_double *)ip);
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
static inline  double c_recip_f64(double a)
{ return 1.0 / a; }
static inline  double c_abs_f64(double a)
{
    return fabs(a);
}
static inline  double c_square_f64(double a)
{ return a * a; }
void DOUBLE_rint
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = rint(src0);
    }
}
void DOUBLE_floor
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = floor(src0);
    }
}
void DOUBLE_ceil
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = ceil(src0);
    }
}
void DOUBLE_trunc
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = trunc(src0);
    }
}
void DOUBLE_sqrt
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = sqrt(src0);
    }
}
void DOUBLE_absolute
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = c_abs_f64(src0);
    }
    npy_clear_floatstatus_barrier((char*)dimensions);
}
void DOUBLE_square
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = c_square_f64(src0);
    }
}
void DOUBLE_reciprocal
(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    const char *src = args[0]; char *dst = args[1];
    const npy_intp src_step = steps[0];
    const npy_intp dst_step = steps[1];
    npy_intp len = dimensions[0];
    for (; len > 0; --len, src += src_step, dst += dst_step) {
        const npyv_lanetype_f64 src0 = *(npyv_lanetype_f64*)src;
        *(npyv_lanetype_f64*)dst = c_recip_f64(src0);
    }
}
static void
DOUBLE_matmul_inner_noblas(void *_ip1, npy_intp is1_m, npy_intp is1_n,
                           void *_ip2, npy_intp is2_n, npy_intp is2_p,
                           void *_op, npy_intp os_m, npy_intp os_p,
                           npy_intp dm, npy_intp dn, npy_intp dp)
{
    npy_intp m, n, p;
    npy_intp ib1_n, ib2_n, ib2_p, ob_p;
    char *ip1 = (char *)_ip1, *ip2 = (char *)_ip2, *op = (char *)_op;
    ib1_n = is1_n * dn;
    ib2_n = is2_n * dn;
    ib2_p = is2_p * dp;
    ob_p = os_p * dp;
    for (m = 0; m < dm; m++) {
        for (p = 0; p < dp; p++) {
            *(npy_double *)op = 0;
            for (n = 0; n < dn; n++) {
                npy_double val1 = (*(npy_double *)ip1);
                npy_double val2 = (*(npy_double *)ip2);
                *(npy_double *)op += val1 * val2;
                ip2 += is2_n;
                ip1 += is1_n;
            }
            ip1 -= ib1_n;
            ip2 -= ib2_n;
            op += os_p;
            ip2 += is2_p;
        }
        op -= ob_p;
        ip2 -= ib2_p;
        ip1 += is1_m;
        op += os_m;
    }
}
static void
LONGLONG_matmul_inner_noblas(void *_ip1, npy_intp is1_m, npy_intp is1_n,
                           void *_ip2, npy_intp is2_n, npy_intp is2_p,
                           void *_op, npy_intp os_m, npy_intp os_p,
                           npy_intp dm, npy_intp dn, npy_intp dp)
{
    npy_intp m, n, p;
    npy_intp ib1_n, ib2_n, ib2_p, ob_p;
    char *ip1 = (char *)_ip1, *ip2 = (char *)_ip2, *op = (char *)_op;
    ib1_n = is1_n * dn;
    ib2_n = is2_n * dn;
    ib2_p = is2_p * dp;
    ob_p = os_p * dp;
    for (m = 0; m < dm; m++) {
        for (p = 0; p < dp; p++) {
            *(npy_longlong *)op = 0;
            for (n = 0; n < dn; n++) {
                npy_longlong val1 = (*(npy_longlong *)ip1);
                npy_longlong val2 = (*(npy_longlong *)ip2);
                *(npy_longlong *)op += val1 * val2;
                ip2 += is2_n;
                ip1 += is1_n;
            }
            ip1 -= ib1_n;
            ip2 -= ib2_n;
            op += os_p;
            ip2 += is2_p;
        }
        op -= ob_p;
        ip2 -= ib2_p;
        ip1 += is1_m;
        op += os_m;
    }
}
static void
BOOL_matmul_inner_noblas(void *_ip1, npy_intp is1_m, npy_intp is1_n,
                           void *_ip2, npy_intp is2_n, npy_intp is2_p,
                           void *_op, npy_intp os_m, npy_intp os_p,
                           npy_intp dm, npy_intp dn, npy_intp dp)
{
    npy_intp m, n, p;
    npy_intp ib2_p, ob_p;
    char *ip1 = (char *)_ip1, *ip2 = (char *)_ip2, *op = (char *)_op;
    ib2_p = is2_p * dp;
    ob_p = os_p * dp;
    for (m = 0; m < dm; m++) {
        for (p = 0; p < dp; p++) {
            char *ip1tmp = ip1;
            char *ip2tmp = ip2;
            *(npy_bool *)op = 0;
            for (n = 0; n < dn; n++) {
                npy_bool val1 = (*(npy_bool *)ip1tmp);
                npy_bool val2 = (*(npy_bool *)ip2tmp);
                if (val1 != 0 && val2 != 0) {
                    *(npy_bool *)op = 1;
                    break;
                }
                ip2tmp += is2_n;
                ip1tmp += is1_n;
            }
            op += os_p;
            ip2 += is2_p;
        }
        op -= ob_p;
        ip2 -= ib2_p;
        ip1 += is1_m;
        op += os_m;
    }
}
void
DOUBLE_matmul(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    npy_intp dOuter = *dimensions++;
    npy_intp iOuter;
    npy_intp s0 = *steps++;
    npy_intp s1 = *steps++;
    npy_intp s2 = *steps++;
    npy_intp dm = dimensions[0];
    npy_intp dn = dimensions[1];
    npy_intp dp = dimensions[2];
    npy_intp is1_m=steps[0], is1_n=steps[1], is2_n=steps[2], is2_p=steps[3],
         os_m=steps[4], os_p=steps[5];
    for (iOuter = 0; iOuter < dOuter; iOuter++,
                         args[0] += s0, args[1] += s1, args[2] += s2) {
        void *ip1=args[0], *ip2=args[1], *op=args[2];
        DOUBLE_matmul_inner_noblas(ip1, is1_m, is1_n,
                                   ip2, is2_n, is2_p,
                                   op, os_m, os_p, dm, dn, dp);
    }
}
void
LONGLONG_matmul(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    npy_intp dOuter = *dimensions++;
    npy_intp iOuter;
    npy_intp s0 = *steps++;
    npy_intp s1 = *steps++;
    npy_intp s2 = *steps++;
    npy_intp dm = dimensions[0];
    npy_intp dn = dimensions[1];
    npy_intp dp = dimensions[2];
    npy_intp is1_m=steps[0], is1_n=steps[1], is2_n=steps[2], is2_p=steps[3],
         os_m=steps[4], os_p=steps[5];
    for (iOuter = 0; iOuter < dOuter; iOuter++,
                         args[0] += s0, args[1] += s1, args[2] += s2) {
        void *ip1=args[0], *ip2=args[1], *op=args[2];
        LONGLONG_matmul_inner_noblas(ip1, is1_m, is1_n,
                                   ip2, is2_n, is2_p,
                                   op, os_m, os_p, dm, dn, dp);
    }
}
void
BOOL_matmul(char **args, npy_intp const *dimensions, npy_intp const *steps, void *__NPY_UNUSED_TAGGEDfunc )
{
    npy_intp dOuter = *dimensions++;
    npy_intp iOuter;
    npy_intp s0 = *steps++;
    npy_intp s1 = *steps++;
    npy_intp s2 = *steps++;
    npy_intp dm = dimensions[0];
    npy_intp dn = dimensions[1];
    npy_intp dp = dimensions[2];
    npy_intp is1_m=steps[0], is1_n=steps[1], is2_n=steps[2], is2_p=steps[3],
         os_m=steps[4], os_p=steps[5];
    for (iOuter = 0; iOuter < dOuter; iOuter++,
                         args[0] += s0, args[1] += s1, args[2] += s2) {
        void *ip1=args[0], *ip2=args[1], *op=args[2];
        BOOL_matmul_inner_noblas(ip1, is1_m, is1_n,
                                   ip2, is2_n, is2_p,
                                   op, os_m, os_p, dm, dn, dp);
    }
}
int LONGLONG_argmax
(npy_longlong *ip, npy_intp n, npy_intp *mindx, PyArrayObject *__NPY_UNUSED_TAGGEDaip )
{
    npy_longlong mp = *ip;
    *mindx = 0;
    npy_intp i = 1;
    for (; i < n; ++i) {
        npy_longlong a = ip[i];
        if (a > mp) {
            mp = a;
            *mindx = i;
        }
    }
    return 0;
}
int LONGLONG_argmin
(npy_longlong *ip, npy_intp n, npy_intp *mindx, PyArrayObject *__NPY_UNUSED_TAGGEDaip )
{
    npy_longlong mp = *ip;
    *mindx = 0;
    npy_intp i = 1;
    for (; i < n; ++i) {
        npy_longlong a = ip[i];
        if (a < mp) {
            mp = a;
            *mindx = i;
        }
    }
    return 0;
}
int DOUBLE_argmax
(npy_double *ip, npy_intp n, npy_intp *mindx, PyArrayObject *__NPY_UNUSED_TAGGEDaip )
{
    if ((__builtin_isnan(*ip))) {
        *mindx = 0;
        return 0;
    }
    npy_double mp = *ip;
    *mindx = 0;
    npy_intp i = 1;
    for (; i < n; ++i) {
        npy_double a = ip[i];
        if (!(a <= mp)) {
            mp = a;
            *mindx = i;
            if ((__builtin_isnan(mp))) {
                break;
            }
        }
    }
    return 0;
}
int DOUBLE_argmin
(npy_double *ip, npy_intp n, npy_intp *mindx, PyArrayObject *__NPY_UNUSED_TAGGEDaip )
{
    if ((__builtin_isnan(*ip))) {
        *mindx = 0;
        return 0;
    }
    npy_double mp = *ip;
    *mindx = 0;
    npy_intp i = 1;
    for (; i < n; ++i) {
        npy_double a = ip[i];
        if (!(a >= mp)) {
            mp = a;
            *mindx = i;
            if ((__builtin_isnan(mp))) {
                break;
            }
        }
    }
    return 0;
}
int BOOL_argmax
(npy_bool *ip, npy_intp len, npy_intp *mindx, PyArrayObject *__NPY_UNUSED_TAGGEDaip )
{
    npy_intp i = 0;
    for (; i < len; ++i) {
        if (ip[i]) {
            *mindx = i;
            return 0;
        }
    }
    *mindx = 0;
    return 0;
}
