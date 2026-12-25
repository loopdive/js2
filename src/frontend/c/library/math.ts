// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions of `math.h`. Those of `float` calculate with `double` and round once, so that nearly every result is
 * the float next to the exact one.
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

export const MATH = String.raw`
${INSTRUCTIONS.map((name) => `float ${name}f(float x) { return __builtin_${name}f(x); }`).join("\n")}
${[...INSTRUCTIONS, ...FUNCTIONS].map((name) => `double ${name}(double x) { return __builtin_${name}(x); }`).join("\n")}
${[...FUNCTIONS, "round"].map((name) => `float ${name}f(float x) { return ${name}(x); }`).join("\n")}
${["pow", "atan2", "fmin", "fmax", "fmod"].map((name) => `float ${name}f(float x, float y) { return ${name}(x, y); }`).join("\n")}
double round(double x) {
  double whole = trunc(x);
  if (fabs(x - whole) < 0.5) return whole;
  return x < 0 ? whole - 1 : whole + 1;
}
double atan2(double y, double x) { return __builtin_atan2(y, x); }
double fmin(double x, double y) { return x != x || y < x ? y : x; }
double fmax(double x, double y) { return x != x || y > x ? y : x; }
/* JavaScript's power of these is not a number. */
double pow(double x, double y) {
  if (x == 1 || (x == -1 && fabs(y) == HUGE_VAL)) return 1;
  return __builtin_pow(x, y);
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
