// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The texts of arrays. What `numpy/_core/arrayprint.py` does with a text per element is done here in C, because the
 * elements are known only at run time. The digits come from NumPy's own `dragon4.c`, which stands in front of this.
 */
export const BEFORE_DRAGON4 = String.raw`
#include <stdint.h>
#include <string.h>
#include <math.h>
/* Only for texts of more than 16,000 characters, which nothing here asks for. */
static void *PyExc_RuntimeError;
static void PyErr_SetString(void *type, const char *text) {}
`;

export const PRINTING_KERNELS = String.raw`
typedef long long whole;
#define DIMENSIONS 4

/* What is written: only counted while there is no place for it. */
static char *output;
static int length;
/* How many spaces it ends with. */
static int spaces;
static void put(char letter) {
  if (output) output[length] = letter;
  length++;
  spaces = letter == ' ' ? spaces + 1 : 0;
}
static void put_all(const char *text, int count) { for (int i = 0; i < count; i++) put(text[i]); }

static struct {
  const char *data;
  int dimensions, total, type, precision, suppress, edge, width, indent, comma;
  int size[DIMENSIONS], step[DIMENSIONS];
} array;

/* The text of one element. */
static char word[512];
static int word_length;

static struct {
  int scientific, precision, min_digits, trim, left, right, exponent;
  int whole_width;
} format;

static double as_double(const char *at) { return *(const double *)at; }
static int is_finite(double x) { return x - x == 0; }

static int digits_of(double x, int is_scientific, int precision, int min_digits, int trim, int left, int right, int exponent) {
  Dragon4_Options options;
  options.scientific = is_scientific;
  options.digit_mode = DigitMode_Unique;
  options.cutoff_mode = is_scientific ? CutoffMode_TotalLength : CutoffMode_FractionLength;
  options.precision = precision;
  options.min_digits = min_digits;
  options.sign = 0;
  options.trim_mode = trim;
  options.digits_left = left;
  options.digits_right = right;
  options.exp_digits = exponent;
  return Dragon4_PrintFloat_IEEE_binary64(&x, &options);
}

static int whole_text(whole value, char *to) {
  char turned[24];
  int count = 0, made = 0;
  unsigned long long rest = value < 0 ? 0ull - (unsigned long long)value : (unsigned long long)value;
  do turned[count++] = '0' + rest % 10; while (rest /= 10);
  if (value < 0) to[made++] = '-';
  while (count) to[made++] = turned[--count];
  return made;
}

/* Of a long array only the edges are shown. */
static int is_shown(int axis, int index) {
  const int size = array.size[axis];
  return array.edge < 0 || size <= 2 * array.edge || index < array.edge || index >= size - array.edge;
}

/* What the format of all elements follows from. */
static struct { double most, least; int finite, others, has_minus_infinity, whole_part, fraction, exponent; whole high, low; int count; } seen;
static int pass;
static int larger(int one, int two) { return one > two ? one : two; }

static void look_at(const char *at) {
  if (array.type == 1) {
    const whole value = *(const whole *)at;
    if (!seen.count++ || value > seen.high) seen.high = value;
    if (seen.count == 1 || value < seen.low) seen.low = value;
    return;
  }
  const double x = as_double(at);
  if (!is_finite(x)) {
    if (!pass) seen.others++, seen.has_minus_infinity |= x < 0;
    return;
  }
  if (!pass) {
    seen.finite++;
    const double size = x < 0 ? -x : x;
    if (size != 0) {
      if (size > seen.most) seen.most = size;
      if (seen.least == 0 || size < seen.least) seen.least = size;
    }
    return;
  }
  const int count = digits_of(x, format.scientific, array.precision, -1, TrimMode_Zeros, -1, -1, -1);
  const char *text = _bigint_static.repr;
  int point = 0, end = 0;
  while (point < count && text[point] != '.') point++;
  end = point;
  while (end < count && text[end] != 'e') end++;
  seen.whole_part = larger(seen.whole_part, point);
  seen.fraction = larger(seen.fraction, end - point - 1);
  if (end < count) seen.exponent = larger(seen.exponent, count - end - 2);
}

static void look(int axis, const char *at) {
  if (axis == array.dimensions) {
    look_at(at);
    return;
  }
  for (int i = 0; i < array.size[axis]; i++) if (is_shown(axis, i)) look(axis + 1, at + i * array.step[axis]);
}

static void find_format(void) {
  memset(&seen, 0, sizeof seen);
  memset(&format, 0, sizeof format);
  if (array.type == 0) return;
  pass = 0;
  look(0, array.data);
  if (array.type == 1) {
    char text[24];
    if (seen.count) format.whole_width = larger(whole_text(seen.high, text), whole_text(seen.low, text));
    return;
  }
  if (seen.most != 0)
    format.scientific = seen.most >= 1e8 || (!array.suppress && (seen.least < 0.0001 || seen.most / seen.least > 1000));
  if (seen.finite) {
    pass = 1;
    look(0, array.data);
    format.left = seen.whole_part;
    if (format.scientific) {
      format.trim = TrimMode_None;
      format.precision = format.min_digits = seen.fraction;
      format.exponent = seen.exponent;
      format.right = seen.exponent + 2 + seen.fraction;
    } else {
      format.trim = TrimMode_Zeros;
      format.precision = array.precision;
      format.right = seen.fraction;
    }
  }
  if (seen.others) {
    const int offset = format.right + 1;
    format.left = larger(format.left, larger(3 - offset, 3 + seen.has_minus_infinity - offset));
  }
}

static void place(const char *text, int count, int width) {
  word_length = 0;
  while (word_length < width - count) word[word_length++] = ' ';
  memcpy(word + word_length, text, count);
  word_length += count;
}

static void write_word(const char *at) {
  if (array.type == 0) {
    if (*at) place("True", 4, array.dimensions ? 5 : 4);
    else place("False", 5, 0);
  } else if (array.type == 1) {
    char text[24];
    place(text, whole_text(*(const whole *)at, text), format.whole_width);
  } else {
    const double x = as_double(at);
    if (is_finite(x)) {
      const int count = digits_of(x, format.scientific, format.precision, format.min_digits, format.trim, format.left,
                                  format.scientific ? -1 : format.right, format.scientific ? format.exponent : -1);
      place(_bigint_static.repr, count, 0);
    } else if (x != x) place("nan", 3, format.left + format.right + 1);
    else place(x < 0 ? "-inf" : "inf", x < 0 ? 4 : 3, format.left + format.right + 1);
  }
}

/* The current line, which loses the spaces at its end when another one begins. */
static int line_start;
static void add_word(int elements_width, int indent) {
  const int line = length - line_start;
  if (line + word_length > elements_width && line > indent) {
    length -= spaces;
    put('\n');
    line_start = length;
    for (int i = 0; i < indent; i++) put(' ');
  }
  put_all(word, word_length);
}
static void separate(void) {
  if (array.comma) put(',');
  put(' ');
}

static void write_part(int axis, const char *at, int indent, int width) {
  const int left = array.dimensions - axis;
  if (!left) {
    write_word(at);
    put_all(word, word_length);
    return;
  }
  const int size = array.size[axis], step = array.step[axis];
  const int is_short = array.edge >= 0 && size > 2 * array.edge;
  put('[');
  for (int i = 0; i < size; i++) {
    const int is_dots = is_short && i == array.edge;
    const int is_last = i == size - 1 && !is_dots;
    if (left == 1) {
      if (is_dots) place("...", 3, 0);
      else write_word(at + i * step);
      add_word(width - 1, indent + 1);
      if (!is_last) separate();
    } else {
      if (i) for (int k = 0; k <= indent; k++) put(' ');
      if (is_dots) put_all("...", 3);
      else write_part(axis + 1, at + i * step, indent + 1, width - 1);
      if (!is_last) {
        if (array.comma) put(',');
        for (int k = 1; k < left; k++) put('\n');
        line_start = length;
      }
    }
    if (is_dots) i = size - array.edge - 1;
  }
  put(']');
}

static void write_all(void) {
  length = 0;
  line_start = -array.indent;
  if (!array.total) {
    put_all("[]", 2);
    return;
  }
  write_part(0, array.data, array.indent, array.width);
}

/* How long the text is. The second kernel writes it. */
int kernel_np_text_length(char *data, int dimensions, int type, int precision, int suppress, int threshold, int edge, int width,
                          int indent, int comma, int n0, int n1, int n2, int n3, int s0, int s1, int s2, int s3) {
  array.data = data;
  array.dimensions = dimensions;
  array.type = type;
  array.precision = precision;
  array.suppress = suppress;
  array.total = n0 * n1 * n2 * n3;
  array.edge = array.total > threshold ? edge : -1;
  array.width = width;
  array.indent = indent;
  array.comma = comma;
  const int sizes[4] = {n0, n1, n2, n3}, steps[4] = {s0, s1, s2, s3};
  for (int i = 0; i < dimensions; i++) array.size[i] = sizes[4 - dimensions + i], array.step[i] = steps[4 - dimensions + i];
  find_format();
  output = 0;
  write_all();
  return length;
}
void kernel_np_text(char *to) {
  output = to;
  write_all();
}
`;
