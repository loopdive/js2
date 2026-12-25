// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions of `math.h`. Those of `float` calculate with `double` and round once, so that nearly every result is
 * the float next to the exact one. That of `exp` is the busiest of them in a neural network, and has its own.
 */
const INSTRUCTIONS = ["sqrt", "fabs"];
const FUNCTIONS = [
  "floor",
  "ceil",
  "trunc",
  "exp",
  "expm1",
  "log",
  "log1p",
  "log2",
  "log10",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "sinh",
  "cosh",
  "tanh",
  "cbrt",
];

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
  .filter((name) => name !== "exp")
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
 * 2^n * e^r with |r| < 0.35, without a branch, so that a loop can calculate several at once. The polynomial is exact to
 * 7e-12, and outside of the range that is cut off the float is 0 or infinite.
 */
float expf(float x) {
  const double low = x < -120 ? -120 : (double)x;
  const double value = low > 100 ? 100 : low;
  const double shift = 6755399441055744.0;
  const double shifted = value * 1.4426950408889634 + shift;
  const double n = shifted - shift;
  const double r = value - n * 0.6931471805599453;
  const double r2 = r * r, r4 = r2 * r2;
  const double first = 1 + r + r2 * (0.5 + r * (1.0 / 6)), second = 1.0 / 24 + r * (1.0 / 120);
  const double third = 1.0 / 720 + r * (1.0 / 5040), last = 1.0 / 40320 + r * (1.0 / 362880);
  const double power = first + r4 * (second + r2 * third + r4 * last);
  return power * __builtin_from_bits((__builtin_bits(shifted) + 1023) << 52);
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
