// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `format` of a number that is known only at run time. */
import type { StagedLibrary } from "../libraries.js";

const FORMATS = `
import _kernels as _k

_ASCII = "".join([chr(code) for code in range(128)])


def text(address, length):
    made = ""
    for index in range(length):
        made += _ASCII[_k.byte(address + index)]
    return made


def number(value, *options):
    length = _k.format_number(value, *options)
    return text(_k.formatted(), length)
`;

const KERNELS = String.raw`
#include <math.h>
#include <stdio.h>
#include <string.h>

/* The longest number has 309 digits in front of the point. */
#define MOST 1024
static char made[MOST];

/* The letters come as numbers: 0 for a separator that is not wanted. */
int kernel_format_number(double value, int type, int precision, int sign, int separator, int align, int fill, int width) {
  char digits[MOST], first[2] = {0, 0};
  if (type == '%') value *= 100;
  if (value < 0 || (value == 0 && 1 / value < 0)) first[0] = '-';
  else if (sign != '-') first[0] = sign;
  value = fabs(value);
  if (value != value) strcpy(digits, "nan");
  else if (type == 'e') snprintf(digits, MOST, "%.*e", precision, value);
  else if (type == 'g') snprintf(digits, MOST, "%.*g", precision, value);
  else snprintf(digits, MOST, "%.*f", precision, value);
  int count = 0;
  char body[MOST];
  int whole = 0;
  while (digits[whole] >= '0' && digits[whole] <= '9') whole++;
  for (int i = 0; digits[i]; i++) {
    if (separator && i && i < whole && (whole - i) % 3 == 0) body[count++] = separator;
    body[count++] = digits[i];
  }
  if (type == '%') body[count++] = '%';
  const int own = count + (first[0] != 0), rest = width > own ? width - own : 0;
  /* '=' fills behind the sign. */
  const int before = align == '>' ? rest : align == '^' ? rest / 2 : 0;
  int length = 0;
  for (int i = 0; i < before; i++) made[length++] = fill;
  if (first[0]) made[length++] = first[0];
  if (align == '=') for (int i = 0; i < rest; i++) made[length++] = fill;
  memcpy(made + length, body, count);
  length += count;
  if (align != '=') for (int i = before; i < rest; i++) made[length++] = fill;
  return length;
}
void *kernel_formatted(void) { return made; }
`;

export const FORMATTING: StagedLibrary = { modules: new Map([["_formats", FORMATS]]), kernels: [KERNELS] };
