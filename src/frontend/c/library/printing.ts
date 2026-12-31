// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `printf` and its siblings. */
export const PRINTING = String.raw`
/* Where the text goes: to a file, or to memory, of which end is the last place. */
typedef struct { FILE *file; char *at; char *end; int count; } __sink;
typedef struct { int left; int plus; int space; int zero; int other; int width; int precision; int longs; int shorts; } __form;

static void __put(__sink *to, const char *text, int length) {
  if (length <= 0) return;
  to->count += length;
  if (to->file) { fwrite(text, 1, length, to->file); return; }
  int room = to->end - to->at;
  if (length > room) length = room;
  memcpy(to->at, text, length);
  to->at += length;
}
static void __repeat(__sink *to, char c, int count) { for (; count > 0; count--) __put(to, &c, 1); }

/* A number with its sign or prefix, zeros and digits, in a field of the form's width. */
static void __put_number(__sink *to, __form *form, const char *prefix, int zeros, const char *digits, int length) {
  int before = strlen(prefix);
  int padding = form->width - before - (zeros > 0 ? zeros : 0) - length;
  if (!form->left && !form->zero) __repeat(to, ' ', padding);
  __put(to, prefix, before);
  if (!form->left && form->zero) __repeat(to, '0', padding);
  __repeat(to, '0', zeros);
  __put(to, digits, length);
  if (form->left) __repeat(to, ' ', padding);
}

static const char *__sign(__form *form, int negative) { return negative ? "-" : form->plus ? "+" : form->space ? " " : ""; }

static void __put_integer(__sink *to, __form *form, unsigned long long value, const char *prefix, int base, char first) {
  char digits[24];
  int at = sizeof(digits);
  for (; value; value /= base) {
    int digit = value % base;
    digits[--at] = digit < 10 ? '0' + digit : first + digit - 10;
  }
  int length = sizeof(digits) - at;
  if (form->precision >= 0) form->zero = 0;
  int zeros = (form->precision < 0 ? 1 : form->precision) - length;
  if (base == 8 && form->other && zeros < 1) zeros = 1;
  __put_number(to, form, prefix, zeros, digits + at, length);
}

/* The digits from the place first on, with a point before the digit that stands at point. */
static int __digits_at(char *to, __decimal *number, int first, int point, int last) {
  int length = 0;
  for (int i = first; i < last; i++) {
    if (i == point) to[length++] = '.';
    to[length++] = i >= 0 && i < number->count ? number->digits[i] : '0';
  }
  return length;
}

static void __put_floating(__sink *to, __form *form, double value, char kind) {
  const char *sign = __sign(form, __builtin_bits(value) >> 63);
  char lower = kind | 32;
  if (value != value || fabs(value) == HUGE_VAL) {
    form->zero = 0;
    const char *word = value != value ? (kind == lower ? "nan" : "NAN") : kind == lower ? "inf" : "INF";
    __put_number(to, form, sign, 0, word, 3);
    return;
  }
  __decimal number;
  __to_decimal(fabs(value), &number);
  int precision = form->precision < 0 ? 6 : form->precision;
  if (precision > 340) precision = 340;
  int keeps_zeros = 1;
  if (lower == 'g') {
    if (precision == 0) precision = 1;
    __round_decimal(&number, precision);
    int power = number.count ? number.point - 1 : 0;
    int fixed = power >= -4 && power < precision;
    while (!form->other && number.count > 0 && number.digits[number.count - 1] == '0') number.count--;
    if (!form->other) precision = number.count ? number.count : 1;
    precision = fixed ? precision - 1 - power : precision - 1;
    if (precision < 0) precision = 0;
    lower = fixed ? 'f' : 'e';
  } else __round_decimal(&number, lower == 'f' ? number.point + precision : precision + 1);
  char text[720];
  int length;
  if (lower == 'f') {
    int point = number.count ? number.point : 0;
    length = __digits_at(text, &number, point < 1 ? point - 1 : 0, point, point + precision);
    if (form->other && precision == 0) text[length++] = '.';
  } else {
    length = __digits_at(text, &number, 0, 1, precision + 1);
    if (form->other && precision == 0) text[length++] = '.';
    int power = number.count ? number.point - 1 : 0;
    text[length++] = kind == 'e' || kind == 'g' ? 'e' : 'E';
    text[length++] = power < 0 ? '-' : '+';
    power = abs(power);
    if (power >= 100) text[length++] = '0' + power / 100;
    text[length++] = '0' + power / 10 % 10;
    text[length++] = '0' + power % 10;
  }
  __put_number(to, form, sign, 0, text, length);
}

static int __number_in(const char **format, va_list *list) {
  if (**format == '*') { (*format)++; return va_arg(*list, int); }
  int value = 0;
  for (; isdigit(**format); (*format)++) value = value * 10 + **format - '0';
  return value;
}

/* Reads what stands between the percent sign and the letter, and answers where the letter is. */
static const char *__read_form(const char *format, __form *form, va_list *list) {
  for (;; format++) {
    if (*format == '-') form->left = 1;
    else if (*format == '+') form->plus = 1;
    else if (*format == ' ') form->space = 1;
    else if (*format == '0') form->zero = 1;
    else if (*format == '#') form->other = 1;
    else break;
  }
  form->width = __number_in(&format, list);
  if (form->width < 0) { form->left = 1; form->width = -form->width; }
  if (*format == '.') { format++; form->precision = __number_in(&format, list); }
  for (;; format++) {
    if (*format == 'l') form->longs++;
    else if (*format == 'j') form->longs = 2;
    else if (*format == 'h') form->shorts++;
    else if (*format != 'z' && *format != 't') break;
  }
  return format;
}

static int __print(__sink *to, const char *format, va_list list) {
  for (;;) {
    const char *start = format;
    while (*format && *format != '%') format++;
    __put(to, start, format - start);
    if (!*format) return to->count;
    start = format++;
    __form form = {.precision = -1};
    format = __read_form(format, &form, &list);
    char kind = *format++;
    switch (kind) {
      case 'd':
      case 'i': {
        long long value = form.longs >= 2 ? va_arg(list, long long) : va_arg(list, int);
        if (form.shorts == 1) value = (short)value;
        if (form.shorts == 2) value = (signed char)value;
        __put_integer(to, &form, value < 0 ? -(unsigned long long)value : value, __sign(&form, value < 0), 10, 'a');
        break;
      }
      case 'u':
      case 'x':
      case 'X':
      case 'o': {
        unsigned long long value = form.longs >= 2 ? va_arg(list, unsigned long long) : va_arg(list, unsigned int);
        if (form.shorts == 1) value = (unsigned short)value;
        if (form.shorts == 2) value = (unsigned char)value;
        const char *prefix = !form.other || !value ? "" : kind == 'x' ? "0x" : kind == 'X' ? "0X" : "";
        __put_integer(to, &form, value, prefix, kind == 'u' ? 10 : kind == 'o' ? 8 : 16, kind == 'X' ? 'A' : 'a');
        break;
      }
      case 'p':
        __put_integer(to, &form, va_arg(list, unsigned int), "0x", 16, 'a');
        break;
      case 'f':
      case 'F':
      case 'e':
      case 'E':
      case 'g':
      case 'G':
        __put_floating(to, &form, va_arg(list, double), kind);
        break;
      case 'c': {
        char c = va_arg(list, int);
        form.zero = 0;
        __put_number(to, &form, "", 0, &c, 1);
        break;
      }
      case 's': {
        const char *text = va_arg(list, const char *);
        if (text == NULL) text = "(null)";
        int length = 0;
        while (length != form.precision && text[length]) length++;
        form.zero = 0;
        __put_number(to, &form, "", 0, text, length);
        break;
      }
      case '%':
        __put(to, "%", 1);
        break;
      default:
        fputs("printf: a form that is not supported\n", stderr);
        abort();
    }
  }
}

int vfprintf(FILE *file, const char *format, va_list list) {
  __sink to = {.file = file};
  return __print(&to, format, list);
}
int vprintf(const char *format, va_list list) { return vfprintf(stdout, format, list); }
int vsnprintf(char *text, size_t size, const char *format, va_list list) {
  char nowhere;
  if (size == 0) text = &nowhere;
  __sink to = {.at = text, .end = text + (size ? size - 1 : 0)};
  int count = __print(&to, format, list);
  *to.at = 0;
  return count;
}
int printf(const char *format, ...) { va_list list; va_start(list, format); return vfprintf(stdout, format, list); }
int fprintf(FILE *file, const char *format, ...) { va_list list; va_start(list, format); return vfprintf(file, format, list); }
int sprintf(char *text, const char *format, ...) {
  va_list list;
  va_start(list, format);
  return vsnprintf(text, LONG_MAX - (long)text, format, list);
}
int snprintf(char *text, size_t size, const char *format, ...) {
  va_list list;
  va_start(list, format);
  return vsnprintf(text, size, format, list);
}
`;
