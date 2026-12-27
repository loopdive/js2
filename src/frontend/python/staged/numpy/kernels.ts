// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What `numpy` asks of `_kernels`, besides the memory. The loops are NumPy's own (`third_party/numpy/loops.c`); here is
 * what NumPy does around them with objects of Python: up to four dimensions, copies, indices and sorting.
 */
const TYPES = [
  ["BOOL", "npy_bool"],
  ["LONGLONG", "npy_longlong"],
  ["DOUBLE", "npy_double"],
] as const;

const ONE = `negative positive absolute sign square logical_not`;
const COMPARISONS = `equal not_equal less less_equal greater greater_equal`;
const TWO = `${COMPARISONS} add subtract multiply divide remainder power maximum minimum logical_and logical_or logical_xor`;
const of = (type: string, names: string): readonly string[] => names.split(" ").map((name) => `${type}_${name}`);

const UNARY = [
  ...of("BOOL", "absolute logical_not"),
  ...of("LONGLONG", `${ONE} invert`),
  ...of(
    "DOUBLE",
    `${ONE} sqrt cbrt exp exp2 expm1 log log2 log10 log1p sin cos tan arcsin arccos arctan sinh cosh tanh`,
  ),
  ...of(
    "DOUBLE",
    "arcsinh arccosh arctanh floor ceil trunc rint isnan isinf isfinite signbit reciprocal deg2rad rad2deg",
  ),
];
const BINARY = [
  ...of("BOOL", `${COMPARISONS} logical_and logical_or`),
  ...of("LONGLONG", `${TWO} bitwise_and bitwise_or bitwise_xor left_shift right_shift gcd lcm`),
  ...of("DOUBLE", `${TWO} floor_divide arctan2 fmax fmin copysign hypot logaddexp`),
];

/** Loops whose result is a truth value. */
const TRUTH = /_(equal|not_equal|less|less_equal|greater|greater_equal|logical_\w+|isnan|isinf|isfinite|signbit)$/;
const typeOf = (loop: string): string => TYPES.find(([type]) => loop.startsWith(`${type}_`))![1];

/** The C that runs a loop once, on numbers of the program that is left. */
function scalarBody(loop: string, ...names: readonly string[]): string {
  const type = typeOf(loop);
  const result = TRUTH.test(loop) ? "npy_bool" : type;
  const values = names.map((name) => `${type} v${name} = ${type === "npy_bool" ? `${name} != 0` : name};`);
  const places = [...names.map((name) => `(Place)&v${name}`), "(Place)&made"].join(", ");
  return `${values.join(" ")} ${result} made; Place args[] = {${places}}; npy_intp one[1] = {1}, steps[3] = {0, 0, 0}; ${loop}(args, one, steps, 0); return made;`;
}

/** What stands in front of NumPy's loops: names of a compiler, of Python's C API and of the C library. */
export const BEFORE_LOOPS = String.raw`
#include <stdint.h>
#include <string.h>
#include <math.h>
#define __builtin_expect(value, usual) (value)
#define __builtin_isnan(x) ((x) != (x))
#define __builtin_isless(x, y) ((x) < (y))
#define __builtin_isgreater(x, y) ((x) > (y))

/* Called where NumPy raises ValueError: integers to negative powers. The program asks for it behind the call. */
static int failed;
typedef struct { int unused; } PyArrayObject;
static void *PyExc_ValueError;
static void npy_gil_error(void *type, const char *text) { failed = 1; }
/* js2 does not print NumPy's warnings. */
int npy_clear_floatstatus_barrier(char *unused) { return 0; }
void npy_set_floatstatus_divbyzero(void) {}
void npy_set_floatstatus_overflow(void) {}

/* Functions that js2's C library does not have. */
double copysign(double x, double sign) {
  const double size = fabs(x);
  return sign < 0 || (sign == 0 && 1 / sign < 0) ? -size : size;
}
double rint(double x) {
  /* Too large for a fraction. */
  if (!(fabs(x) < 4503599627370496.0)) return x;
  return copysign(fabs(x) + 4503599627370496.0 - 4503599627370496.0, x);
}
double exp2(double x) { return pow(2, x); }
double asinh(double x) {
  const double size = fabs(x);
  if (size > 1e8) return x - x == 0 ? copysign(log(size) + 0.693147180559945309417232121458176568, x) : x;
  return copysign(log1p(size + size * size / (1 + sqrt(size * size + 1))), x);
}
double acosh(double x) {
  if (x > 1e8) return log(x) + 0.693147180559945309417232121458176568;
  return log1p(x - 1 + sqrt((x - 1) * (x - 1) + 2 * (x - 1)));
}
double atanh(double x) { return copysign(0.5 * log1p(2 * fabs(x) / (1 - fabs(x))), x); }
`;

export const LOOP_KERNELS = String.raw`
typedef char *Place;

int kernel_np_failed(void) {
  int result = failed;
  failed = 0;
  return result;
}

/* Loops that NumPy makes of a function of one or two numbers, or writes in C++. */
#define LOOP_OF_ONE(name, type, result, value)                                                             \
  void name(char **args, npy_intp const *n, npy_intp const *steps, void *data) {                           \
    for (int i = 0; i < n[0]; i++) {                                                                       \
      const type x = *(type *)(args[0] + i * steps[0]);                                                    \
      *(result *)(args[1] + i * steps[1]) = value;                                                         \
    }                                                                                                      \
  }
#define LOOP_OF_TWO(name, type, value)                                                                     \
  void name(char **args, npy_intp const *n, npy_intp const *steps, void *data) {                           \
    for (int i = 0; i < n[0]; i++) {                                                                       \
      const type x = *(type *)(args[0] + i * steps[0]), y = *(type *)(args[1] + i * steps[1]);             \
      *(type *)(args[2] + i * steps[2]) = value;                                                           \
    }                                                                                                      \
  }
LOOP_OF_ONE(BOOL_logical_not, npy_bool, npy_bool, !x)
LOOP_OF_ONE(BOOL_absolute, npy_bool, npy_bool, x)
LOOP_OF_TWO(BOOL_logical_and, npy_bool, x && y)
LOOP_OF_TWO(BOOL_logical_or, npy_bool, x || y)
LOOP_OF_ONE(LONGLONG_reciprocal, npy_longlong, npy_longlong, x ? 1 / x : -9223372036854775807ll - 1)
LOOP_OF_ONE(DOUBLE_isnan, double, npy_bool, x != x)
LOOP_OF_ONE(DOUBLE_isfinite, double, npy_bool, x - x == 0)
LOOP_OF_ONE(DOUBLE_isinf, double, npy_bool, x == x && x - x != 0)
LOOP_OF_ONE(DOUBLE_signbit, double, npy_bool, x < 0 || (x == 0 && 1 / x < 0))
LOOP_OF_ONE(DOUBLE_sin, double, double, sin(x))
LOOP_OF_ONE(DOUBLE_cos, double, double, cos(x))
LOOP_OF_ONE(DOUBLE_tanh, double, double, tanh(x))
LOOP_OF_ONE(DOUBLE_deg2rad, double, double, x * (3.141592653589793238462643383279502884 / 180.0))
LOOP_OF_ONE(DOUBLE_rad2deg, double, double, x * (180.0 / 3.141592653589793238462643383279502884))
static double hypotenuse(double x, double y) {
  if (isinf(x) || isinf(y)) return HUGE_VAL;
  x = fabs(x), y = fabs(y);
  const double large = x > y ? x : y, small = x > y ? y : x;
  if (large == 0 || large != large || small != small) return x + y;
  const double part = small / large;
  /* Without a scale the squares lose nothing. */
  return large < 1e150 && small > 1e-150 ? sqrt(large * large + small * small) : large * sqrt(1 + part * part);
}
LOOP_OF_TWO(DOUBLE_hypot, double, hypotenuse(x, y))
static double added_exponents(double x, double y) {
  if (x == y) return x + 0.693147180559945309417232121458176568;
  const double rest = x - y;
  return rest > 0 ? x + log1p(exp(-rest)) : rest <= 0 ? y + log1p(exp(rest)) : rest;
}
LOOP_OF_TWO(DOUBLE_logaddexp, double, added_exponents(x, y))

/* The sizes of up to four dimensions, and the steps in bytes between the elements of an operand. */
#define SHAPE int n0, int n1, int n2, int n3
#define STEPS(x) int x##0, int x##1, int x##2, int x##3
#define OUTER for (int i = 0; i < n0; i++) for (int j = 0; j < n1; j++) for (int k = 0; k < n2; k++)
#define ROW(x) x + i * x##0 + j * x##1 + k * x##2
#define KERNEL_OF_ONE(loop)                                                   \
  void kernel_##loop(Place to, Place a, SHAPE, STEPS(to), STEPS(a)) {         \
    npy_intp size[1] = {n3}, steps[2] = {a3, to3};                            \
    OUTER {                                                                   \
      Place args[2] = {ROW(a), ROW(to)};                                      \
      loop(args, size, steps, 0);                                             \
    }                                                                         \
  }
#define KERNEL_OF_TWO(loop)                                                   \
  void kernel_##loop(Place to, Place a, Place b, SHAPE, STEPS(to), STEPS(a), STEPS(b)) { \
    npy_intp size[1] = {n3}, steps[3] = {a3, b3, to3};                        \
    OUTER {                                                                   \
      Place args[3] = {ROW(a), ROW(b), ROW(to)};                              \
      loop(args, size, steps, 0);                                             \
    }                                                                         \
  }
${UNARY.map((name) => `KERNEL_OF_ONE(${name})`).join("\n")}
${BINARY.map((name) => `KERNEL_OF_TWO(${name})`).join("\n")}

/* The same for single numbers. */
${UNARY.map((name) => `double kernel_np_one_${name}(double a) { ${scalarBody(name, "a")} }`).join("\n")}
${BINARY.map((name) => `double kernel_np_one_${name}(double a, double b) { ${scalarBody(name, "a", "b")} }`).join("\n")}

/* Copies, with the conversion of each element. A truth value is 1 for any number but 0. */
#define EACH OUTER for (int l = 0; l < n3; l++)
#define AT(x) (x + i * x##0 + j * x##1 + k * x##2 + l * x##3)
#define COPY(name, from, to_type, convert)                                    \
  void kernel_np_copy_##name(Place to, Place a, SHAPE, STEPS(to), STEPS(a)) { \
    EACH { const from x = *(from *)AT(a); *(to_type *)AT(to) = convert; }     \
  }
${TYPES.flatMap(([from, type], one) =>
  TYPES.map(([to, target], two) => {
    // A float that no integer stands for becomes the smallest one, as on x86.
    const whole = `x > -9223372036854775809.0 && x < 9223372036854775808.0 ? (npy_longlong)x : (npy_longlong)(1ull << 63)`;
    const value = to === "BOOL" && one ? "x != 0" : one > two ? whole : "x";
    return `COPY(${from}_${to}, ${type}, ${target}, ${value})`;
  }),
).join("\n")}

/* Python's numbers are doubles in the program that is left. */
double kernel_np_load_BOOL(Place from) { return *from; }
double kernel_np_load_LONGLONG(Place from) { return *(npy_longlong *)from; }
double kernel_np_load_DOUBLE(Place from) { return *(double *)from; }
void kernel_np_store_BOOL(Place to, double value) { *to = value != 0; }
void kernel_np_store_LONGLONG(Place to, double value) { *(npy_longlong *)to = value; }
void kernel_np_store_DOUBLE(Place to, double value) { *(double *)to = value; }

/* start, second, and so on with the same step, as the fill of NumPy's types does it. */
void kernel_np_fill_DOUBLE(Place to, double start, double second, int count) {
  const double delta = second - start;
  for (int i = 0; i < count; i++) ((double *)to)[i] = start + i * delta;
}
void kernel_np_fill_LONGLONG(Place to, double start, double second, int count) {
  const npy_longlong first = start, delta = second - start;
  for (int i = 0; i < count; i++) ((npy_longlong *)to)[i] = first + i * delta;
}

/* For arrays without gaps. */
int kernel_np_count(Place a, int size) {
  int count = 0;
  for (int i = 0; i < size; i++) count += a[i] != 0;
  return count;
}
/* The indices along one dimension of all elements that are true, for an array without gaps. */
void kernel_np_nonzero(Place to, Place a, int total, int size, int inner) {
  npy_longlong *next = (npy_longlong *)to;
  for (int i = 0; i < total; i++) if (a[i]) *next++ = i / inner % size;
}

/*
 * Turn the indices of one dimension into distances in bytes and add them to those of the dimensions before. The first
 * index that is out of bounds is left in bad_index.
 */
static npy_longlong bad_index;
double kernel_np_bad_index(void) { return bad_index; }
int kernel_np_distances(Place to, Place a, int count, int size, int step) {
  npy_longlong *distances = (npy_longlong *)to, *indices = (npy_longlong *)a;
  for (int i = 0; i < count; i++) {
    const npy_longlong index = indices[i] < 0 ? indices[i] + size : indices[i];
    if (index < 0 || index >= size) { bad_index = indices[i]; return 1; }
    distances[i] += index * step;
  }
  return 0;
}
/* For each distance the elements of a part of the array, which stands at that distance from a. */
#define PARTS(name, target, source)                                                                      \
  void kernel_np_##name(Place to, Place a, Place distances, int count, int step, int size, SHAPE, STEPS(to), STEPS(a)) { \
    for (int part = 0; part < count; part++, to += step) {                                              \
      const int distance = ((npy_longlong *)distances)[part];                                            \
      EACH if (size == 1) *(target) = *(source); else *(npy_longlong *)(target) = *(npy_longlong *)(source);         \
    }                                                                                                    \
  }
PARTS(gather, AT(to), AT(a) + distance)
PARTS(scatter, AT(a) + distance, AT(to))

/* mask ? a : b */
#define WHERE(name, type)                                                                                  \
  void kernel_np_where_##name(Place to, Place m, Place a, Place b, SHAPE, STEPS(to), STEPS(m), STEPS(a), STEPS(b)) { \
    EACH *(type *)AT(to) = *(type *)(*AT(m) ? AT(a) : AT(b));                                              \
  }
WHERE(BYTE, char)
WHERE(WORD, npy_longlong)

/* Running results along the last of three dimensions of an array without gaps. */
#define RUNNING(name, type, start, next)                                      \
  void kernel_np_##name(Place to, Place a, int rows, int count) {             \
    for (int i = 0; i < rows; i++) {                                          \
      type total = start;                                                     \
      for (int j = 0; j < count; j++) {                                       \
        const type x = ((type *)a)[i * count + j];                            \
        ((type *)to)[i * count + j] = total = j ? next : x;                   \
      }                                                                       \
    }                                                                         \
  }
#define RUNNINGS(name, type)                                                  \
  RUNNING(running_##name##_add, type, 0, total + x)                           \
  RUNNING(running_##name##_multiply, type, 1, total * x)                      \
  RUNNING(running_##name##_maximum, type, 0, total >= x || total != total ? total : x) \
  RUNNING(running_##name##_minimum, type, 0, total <= x || total != total ? total : x)
RUNNINGS(LONGLONG, npy_longlong)
RUNNINGS(DOUBLE, npy_double)

/* The place of the largest or smallest element of each row. */
#define ARG(loop, type)                                                       \
  void kernel_np_##loop(Place to, Place a, int rows, int count) {             \
    for (int i = 0; i < rows; i++) {                                          \
      npy_intp place;                                                         \
      loop((type *)a + i * count, count, &place, 0);                          \
      ((npy_longlong *)to)[i] = place;                                        \
    }                                                                         \
  }
ARG(BOOL_argmax, npy_bool)
ARG(LONGLONG_argmax, npy_longlong)
ARG(LONGLONG_argmin, npy_longlong)
ARG(DOUBLE_argmax, npy_double)
ARG(DOUBLE_argmin, npy_double)

/* Sort rows by merging, so that equal elements keep their order. NaN is behind every number. NumPy's are in C++. */
#define BEFORE_DOUBLE(x, y) ((x) < (y) || ((y) != (y) && (x) == (x)))
#define BEFORE_LONGLONG(x, y) ((x) < (y))
#define BEFORE_BOOL(x, y) ((x) < (y))
#define SORT(name, type)                                                      \
  void kernel_np_sort_##name(Place a, Place work, int rows, int count) {      \
    for (int row = 0; row < rows; row++) {                                    \
      type *from = (type *)a + row * count, *to = (type *)work;               \
      for (int width = 1; width < count; width *= 2) {                        \
        for (int start = 0; start < count; start += 2 * width) {              \
          int i = start, middle = start + width < count ? start + width : count; \
          int j = middle, stop = middle + width < count ? middle + width : count; \
          for (int k = start; k < stop; k++)                                  \
            to[k] = j >= stop || (i < middle && !(BEFORE_##name(from[j], from[i]))) ? from[i++] : from[j++]; \
        }                                                                     \
        type *swap = from; from = to; to = swap;                              \
      }                                                                       \
      if (from == (type *)work) memcpy(to, from, count * sizeof(type));       \
    }                                                                         \
  }                                                                           \
  /* The same with indices. */                                                \
  void kernel_np_argsort_##name(Place places, Place a, Place work, int rows, int count) { \
    for (int row = 0; row < rows; row++) {                                    \
      type *values = (type *)a + row * count;                                 \
      npy_longlong *from = (npy_longlong *)places + row * count, *to = (npy_longlong *)work; \
      for (int i = 0; i < count; i++) from[i] = i;                            \
      for (int width = 1; width < count; width *= 2) {                        \
        for (int start = 0; start < count; start += 2 * width) {              \
          int i = start, middle = start + width < count ? start + width : count; \
          int j = middle, stop = middle + width < count ? middle + width : count; \
          for (int k = start; k < stop; k++)                                  \
            to[k] = j >= stop || (i < middle && !(BEFORE_##name(values[from[j]], values[from[i]]))) ? from[i++] : from[j++]; \
        }                                                                     \
        npy_longlong *swap = from; from = to; to = swap;                      \
      }                                                                       \
      if (from == (npy_longlong *)work) memcpy(to, from, count * 8);          \
    }                                                                         \
  }                                                                           \
  /* Where each value belongs among the sorted ones. */                       \
  void kernel_np_search_##name(Place to, Place a, Place values, int length, int count, int right) { \
    for (int i = 0; i < count; i++) {                                         \
      const type value = ((type *)values)[i];                                 \
      int low = 0, high = length;                                             \
      while (low < high) {                                                    \
        const int middle = (low + high) / 2;                                  \
        const type x = ((type *)a)[middle];                                   \
        if (right ? !(BEFORE_##name(value, x)) : (BEFORE_##name(x, value))) low = middle + 1; else high = middle; \
      }                                                                       \
      ((npy_longlong *)to)[i] = low;                                          \
    }                                                                         \
  }
SORT(BOOL, npy_bool)
SORT(LONGLONG, npy_longlong)
SORT(DOUBLE, npy_double)

/* What NumPy asks a BLAS for. Four rows and columns of the product at once stay in registers, and parts of \`b\` that fit
   the processor's cache lie together. Every sum is added up in the order of NumPy's own loop. */
#define ROWS 256
#define COLUMNS 64
static double packed[ROWS * COLUMNS];
static void four_rows(double *to, const double *a, const double *b, int n, int p, int step) {
  double *to1 = to + p, *to2 = to1 + p, *to3 = to2 + p;
  const double *a1 = a + n, *a2 = a1 + n, *a3 = a2 + n;
  double s00 = to[0], s01 = to[1], s02 = to[2], s03 = to[3];
  double s10 = to1[0], s11 = to1[1], s12 = to1[2], s13 = to1[3];
  double s20 = to2[0], s21 = to2[1], s22 = to2[2], s23 = to2[3];
  double s30 = to3[0], s31 = to3[1], s32 = to3[2], s33 = to3[3];
  for (int k = 0; k < step; k++, b += 4) {
    const double b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
    const double x0 = a[k];
    s00 += x0 * b0; s01 += x0 * b1; s02 += x0 * b2; s03 += x0 * b3;
    const double x1 = a1[k];
    s10 += x1 * b0; s11 += x1 * b1; s12 += x1 * b2; s13 += x1 * b3;
    const double x2 = a2[k];
    s20 += x2 * b0; s21 += x2 * b1; s22 += x2 * b2; s23 += x2 * b3;
    const double x3 = a3[k];
    s30 += x3 * b0; s31 += x3 * b1; s32 += x3 * b2; s33 += x3 * b3;
  }
  to[0] = s00; to[1] = s01; to[2] = s02; to[3] = s03;
  to1[0] = s10; to1[1] = s11; to1[2] = s12; to1[3] = s13;
  to2[0] = s20; to2[1] = s21; to2[2] = s22; to2[3] = s23;
  to3[0] = s30; to3[1] = s31; to3[2] = s32; to3[3] = s33;
}
/* The same for some rows and columns, four rows of \`b\` in one pass. */
static void row_by_row(double *to, const double *left, const double *b, int rows, int columns, int n, int p) {
  for (int i = 0; i < rows; i++, to += p, left += n) {
    const double *right = b;
    int k = 0;
    for (; k + 3 < n; k += 4, right += 4 * p) {
      const double x0 = left[k], x1 = left[k + 1], x2 = left[k + 2], x3 = left[k + 3];
      const double *r1 = right + p, *r2 = r1 + p, *r3 = r2 + p;
      for (int j = 0; j < columns; j++) to[j] = to[j] + x0 * right[j] + x1 * r1[j] + x2 * r2[j] + x3 * r3[j];
    }
    for (; k < n; k++, right += p) {
      const double x = left[k];
      for (int j = 0; j < columns; j++) to[j] += x * right[j];
    }
  }
}
void kernel_np_matmul_DOUBLE(Place to, Place a, Place b, int m, int n, int p) {
  double *result = (double *)to;
  const double *left = (double *)a, *right = (double *)b;
  const int rows = m & ~3, columns = p & ~3;
  memset(result, 0, (size_t)m * p * 8);
  for (int from = 0; rows > 0 && from < n; from += ROWS) {
    const int step = n - from < ROWS ? n - from : ROWS;
    for (int first = 0; first < columns; first += COLUMNS) {
      const int end = first + COLUMNS < columns ? first + COLUMNS : columns;
      double *next = packed;
      for (int j = first; j < end; j += 4)
        for (int k = from; k < from + step; k++, next += 4) {
          const double *row = right + k * p + j;
          next[0] = row[0]; next[1] = row[1]; next[2] = row[2]; next[3] = row[3];
        }
      for (int i = 0; i < rows; i += 4)
        for (int j = first; j < end; j += 4)
          four_rows(result + i * p + j, left + i * n + from, packed + (j - first) * step, n, p, step);
    }
  }
  if (columns < p) row_by_row(result + columns, left, right + columns, rows, p - columns, n, p);
  row_by_row(result + rows * p, left + rows * n, right, m - rows, p, n, p);
}
#define MATMUL(name, itemsize)                                                                                  \
  void kernel_np_matmul_##name(Place to, Place a, Place b, int m, int n, int p) {                               \
    Place args[3] = {a, b, to};                                                                                 \
    npy_intp sizes[4] = {1, m, n, p};                                                                           \
    npy_intp steps[9] = {0, 0, 0, n * itemsize, itemsize, p * itemsize, itemsize, p * itemsize, itemsize};      \
    name##_matmul(args, sizes, steps, 0);                                                                       \
  }
MATMUL(BOOL, 1)
MATMUL(LONGLONG, 8)
`;
