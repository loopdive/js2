// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions of `math.h`. Those of `float` calculate with `double` and round once, so that nearly every result is
 * the float next to the exact one. `exp`, `tanh` and `cosh` are the busiest of them in a neural network, and have their
 * own.
 */
import { INSTRUCTIONS, INTRINSICS_OF_ONE, ROUNDINGS } from "./math-names.js";

/** Those of `float` that a loop can calculate several of at once. */
const SEVERAL_AT_ONCE: readonly string[] = ["exp", "tanh", "cosh"];
const FUNCTIONS = [...ROUNDINGS, ...INTRINSICS_OF_ONE];

/** Short enough to be copied into a loop, where a power that every pass needs is calculated once. */
const power = (type: string, name: string) => String.raw`${type} ${name}(${type} x, ${type} y) {
  const double power = __builtin_pow(x, y);
  /* JavaScript's power of these is not a number. */
  return (x == 1.0) | ((x == -1.0) & (__builtin_fabs(y) == HUGE_VAL)) ? 1.0 : power;
}`;

export const MATH = String.raw`
${INSTRUCTIONS.map((name) => `float ${name}f(float x) { return __builtin_${name}f(x); }`).join("\n")}
${[...INSTRUCTIONS, ...FUNCTIONS].map((name) => `double ${name}(double x) { return __builtin_${name}(x); }`).join("\n")}
${[...FUNCTIONS, "round"]
  .filter((name) => !SEVERAL_AT_ONCE.includes(name))
  .map((name) => `float ${name}f(float x) { return ${name}(x); }`)
  .join("\n")}
${["atan2", "fmin", "fmax", "fmod"].map((name) => `float ${name}f(float x, float y) { return ${name}(x, y); }`).join("\n")}
double round(double x) {
  double whole = trunc(x);
  if (fabs(x - whole) < 0.5) return whole;
  return x < 0 ? whole - 1 : whole + 1;
}
double atan2(double y, double x) { return __builtin_atan2(y, x); }
double fmin(double x, double y) { return x != x || y < x ? y : x; }
double fmax(double x, double y) { return x != x || y > x ? y : x; }
${power("double", "pow")}
${power("float", "powf")}
/*
 * e^x is 2^n * e^r with |r| < 0.35, here without a branch. A sum with __exp_shift has n in its last bits. The polynomial
 * is e^r - 1, exact to 7e-12.
 */
static const double __exp_shift = 6755399441055744.0;
static double __exp_shifted(double x) { return x * 1.4426950408889634 + __exp_shift; }
static double __exp_scale(double shifted) { return __builtin_from_bits((__builtin_bits(shifted) + 1023) << 52); }
static double __exp_rest(double x, double shifted) {
  const double r = x - (shifted - __exp_shift) * 0.6931471805599453;
  const double r2 = r * r, r4 = r2 * r2;
  const double first = 0.5 + r * (1.0 / 6), second = 1.0 / 24 + r * (1.0 / 120);
  const double third = 1.0 / 720 + r * (1.0 / 5040), last = 1.0 / 40320 + r * (1.0 / 362880);
  return r + r2 * (first + r2 * second + r4 * (third + r2 * last));
}
static double __within(double x, double limit) {
  const double low = x < -limit ? -limit : x;
  return low > limit ? limit : low;
}
/* Outside of the range that is cut off the float is 0 or infinite. */
float expf(float x) {
  const double value = __within(x, 120), shifted = __exp_shifted(value);
  return (1 + __exp_rest(value, shifted)) * __exp_scale(shifted);
}
float coshf(float x) {
  const double value = __within(x, 120), shifted = __exp_shifted(value);
  const double power = (1 + __exp_rest(value, shifted)) * __exp_scale(shifted);
  return (power + 1 / power) * 0.5;
}
/* With e^2x - 1, which keeps its digits where x is small. */
float tanhf(float x) {
  const double value = __within(2 * (double)x, 60), shifted = __exp_shifted(value), scale = __exp_scale(shifted);
  const double less = scale * __exp_rest(value, shifted) + (scale - 1);
  return x == 0 ? x : (float)(less / (less + 2));
}
double fmod(double x, double y) {
  double left = fabs(x), size = fabs(y);
  if (!(size > 0) || !(left < HUGE_VAL)) return NAN;
  while (left >= size) {
    double part = size;
    while (left - part >= part) part += part;
    left -= part;
  }
  return x < 0 ? -left : left;
}
`;
