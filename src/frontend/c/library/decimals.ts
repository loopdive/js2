// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The exact decimal digits of a double: every double is a whole number times a power of two, and so of ten. */
export const DECIMALS = String.raw`
#define __DIGITS 1100
/* The digits of a positive number, "0." before them and times ten to the power of point. */
typedef struct { char digits[__DIGITS]; int count; int point; } __decimal;

static int __times(unsigned int *blocks, int count, unsigned int factor) {
  unsigned long long carry = 0;
  for (int i = 0; i < count; i++) {
    carry += (unsigned long long)blocks[i] * factor;
    blocks[i] = carry % 1000000000;
    carry /= 1000000000;
  }
  if (carry) blocks[count++] = carry;
  return count;
}

static void __to_decimal(double value, __decimal *to) {
  unsigned long long bits = __builtin_bits(value);
  int exponent = (int)(bits >> 52) & 2047;
  unsigned long long whole = bits & ((1ull << 52) - 1);
  if (exponent) whole |= 1ull << 52;
  else exponent = 1;
  exponent -= 1075;
  to->count = 0;
  to->point = 0;
  if (!whole) return;
  while (!(whole & 1)) { whole >>= 1; exponent++; }
  unsigned int blocks[__DIGITS / 9];
  int count = 0;
  for (; whole; whole /= 1000000000) blocks[count++] = whole % 1000000000;
  for (int left = exponent; left > 0; left -= 29) count = __times(blocks, count, 1u << (left < 29 ? left : 29));
  for (int left = -exponent; left > 0; left -= 13) {
    unsigned int power = 1;
    for (int i = 0; i < left && i < 13; i++) power *= 5;
    count = __times(blocks, count, power);
  }
  for (int i = count - 1; i >= 0; i--) {
    unsigned int block = blocks[i];
    for (int place = 8; place >= 0; place--) {
      to->digits[to->count + place] = '0' + block % 10;
      block /= 10;
    }
    to->count += 9;
  }
  int zeros = 0;
  while (to->digits[zeros] == '0') zeros++;
  to->count -= zeros;
  memmove(to->digits, to->digits + zeros, to->count);
  to->point = to->count + (exponent < 0 ? exponent : 0);
}

/* Leaves so many digits; a number in the middle goes to the even one. */
static void __round_decimal(__decimal *number, int keep) {
  if (keep >= number->count) return;
  if (keep < 0) { number->count = 0; return; }
  char *digits = number->digits;
  int up = digits[keep] > '5';
  if (digits[keep] == '5') {
    for (int i = keep + 1; i < number->count; i++) up |= digits[i] != '0';
    up |= keep > 0 && (digits[keep - 1] & 1);
  }
  number->count = keep;
  if (!up) return;
  int i = keep - 1;
  for (; i >= 0 && digits[i] == '9'; i--) digits[i] = '0';
  if (i >= 0) { digits[i]++; return; }
  memmove(digits + 1, digits, keep);
  digits[0] = '1';
  number->count++;
  number->point++;
}

/* Enough for the decimal numbers that people write: up to 19 digits are exact, and each power of ten rounds. */
double strtod(const char *text, char **end) {
  const char *at = text;
  while (isspace(*at)) at++;
  int negative = *at == '-';
  if (*at == '-' || *at == '+') at++;
  unsigned long long whole = 0;
  int exponent = 0, found = 0, behind = 0;
  for (;; at++) {
    if (*at == '.' && !behind) { behind = 1; continue; }
    if (!isdigit(*at)) break;
    found = 1;
    if (whole < 1000000000000000000ull) { whole = whole * 10 + (*at - '0'); exponent -= behind; }
    else exponent += !behind;
  }
  if (found && (*at | 32) == 'e') {
    char *last;
    long power = strtol(at + 1, &last, 10);
    if (last != at + 1) { at = last; exponent += power; }
  }
  if (end) *end = (char *)(found ? at : text);
  double value = whole;
  double power = 1;
  for (int i = abs(exponent); i > 0; i--) power *= 10;
  value = exponent < 0 ? value / power : value * power;
  return negative ? -value : value;
}
double atof(const char *text) { return strtod(text, NULL); }
`;
