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
  for (; carry; carry /= 1000000000) blocks[count++] = carry % 1000000000;
  return count;
}

/* A positive double is so many times two to the power of exponent. */
static unsigned long long __parts(unsigned long long bits, int *exponent) {
  int power = (int)(bits >> 52) & 2047;
  unsigned long long whole = bits & ((1ull << 52) - 1);
  *exponent = (power ? power : 1) - 1075;
  return power ? whole | 1ull << 52 : whole;
}

static void __power_of_two(unsigned long long whole, int exponent, __decimal *to) {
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

static void __to_decimal(double value, __decimal *to) {
  int exponent;
  unsigned long long whole = __parts(__builtin_bits(value), &exponent);
  __power_of_two(whole, exponent, to);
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

static int __compare(const __decimal *a, const __decimal *b) {
  if (a->point != b->point) return a->point < b->point ? -1 : 1;
  for (int i = 0; i < a->count || i < b->count; i++) {
    int difference = (i < a->count ? a->digits[i] : '0') - (i < b->count ? b->digits[i] : '0');
    if (difference) return difference;
  }
  return 0;
}

/* Whether the number is nearer to the double behind the one with these bits; in the middle, the even one is. */
static int __is_above(const __decimal *number, unsigned long long bits) {
  int exponent;
  unsigned long long whole = __parts(bits, &exponent);
  __decimal middle;
  __power_of_two(2 * whole + 1, exponent - 1, &middle);
  int order = __compare(number, &middle);
  return order > 0 || (order == 0 && (bits & 1));
}

static double __nearest(const __decimal *number) {
  if (number->count == 0 || number->point < -330) return 0;
  if (number->point > 310) return HUGE_VAL;
  unsigned long long whole = 0;
  int used = 0;
  for (; used < number->count && used < 17; used++) whole = whole * 10 + (number->digits[used] - '0');
  int power = number->point - used;
  double value = whole;
  if (used == number->count && used <= 15 && abs(power) <= 22) {
    double ten = 1;
    for (int i = abs(power); i > 0; i--) ten *= 10;
    return power < 0 ? value / ten : value * ten;
  }
  /* In two steps, because the power of ten alone can be too small. */
  value = value * __builtin_pow(10, power / 2) * __builtin_pow(10, power - power / 2);
  const unsigned long long infinite = 2047ull << 52;
  unsigned long long bits = __builtin_bits(value);
  while (bits < infinite && __is_above(number, bits)) bits++;
  while (bits > 0 && !__is_above(number, bits - 1)) bits--;
  return __builtin_from_bits(bits);
}

double strtod(const char *text, char **end) {
  const char *at = text;
  while (isspace(*at)) at++;
  int negative = *at == '-';
  if (*at == '-' || *at == '+') at++;
  __decimal number;
  number.count = number.point = 0;
  int found = 0, behind = 0;
  for (;; at++) {
    if (*at == '.' && !behind) { behind = 1; continue; }
    if (!isdigit(*at)) break;
    found = 1;
    if (number.count == 0 && *at == '0') number.point -= behind;
    else {
      number.point += !behind;
      if (number.count < __DIGITS) number.digits[number.count++] = *at;
      /* No middle between two doubles has so many digits. */
      else if (*at != '0') number.digits[__DIGITS - 1] = '1';
    }
  }
  if (found && (*at | 32) == 'e') {
    char *last;
    long power = strtol(at + 1, &last, 10);
    if (last != at + 1) { at = last; number.point += power; }
  }
  if (end) *end = (char *)(found ? at : text);
  double value = __nearest(&number);
  return negative ? -value : value;
}
double atof(const char *text) { return strtod(text, NULL); }
`;
