// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The start of a native Python program, in C. As `runtime/python-run.ts` does, it takes the text that the program printed
// when that has ended, and what ended it.

import { RAISED_MARK } from "../shared/contracts/native-output.js";
import type { ProgramMain } from "./build-executable.js";

export const PYTHON_OUTPUT_C = String.raw`
void js2___module_init(void);
int32_t js2___stdout_prepare(void);
int32_t js2___stdout_char(int32_t);

static int unit_at(int32_t at) { return js2___stdout_char(at) & 0xffff; }
/* The units of UTF-16 as UTF-8. Python programs have no characters beyond one unit. */
static void write_units(FILE *to, int32_t at, int32_t end) {
  for (; at < end; at++) {
    int point = unit_at(at), more = (point >= 0x80) + (point >= 0x800);
    putc(more ? (0xff00 >> (more + 1) & 0xff) | point >> 6 * more : point, to);
    while (more--) putc(0x80 | (point >> 6 * more & 0x3f), to);
  }
}

/* An exception ends the text with its message, a mark and its length. */
static int raised_range(int32_t *start, int32_t *end) {
  int32_t size = js2___stdout_prepare(), mark = size;
  while (mark > 0 && unit_at(mark - 1) != MARK) --mark;
  if (!mark || mark == size) return 0;
  int64_t length = 0;
  for (int32_t at = mark; at < size; at++) {
    int digit = unit_at(at) - '0';
    if ((unsigned)digit > 9 || (length = 10 * length + digit) >= mark) return 0;
  }
  *end = mark - 1;
  *start = *end - (int32_t)length;
  return 1;
}
`.replace("MARK", String(RAISED_MARK.charCodeAt(0)));

const MAIN_C =
  PYTHON_OUTPUT_C +
  String.raw`
static void report_raised(void) {
  int32_t start, end;
  if (!raised_range(&start, &end)) return;
  write_units(stdout, 0, start);
  fflush(stdout);
  write_units(stderr, start, end);
  putc('\n', stderr);
  system_exit(1);
}

int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  on_uncaught = report_raised;
  js2___module_init();
  write_units(stdout, 0, js2___stdout_prepare());
  return fflush(stdout) ? 1 : 0;
}
`;

/** Starts a Python program, for `buildExecutable`. */
export const PYTHON_MAIN: ProgramMain = {
  text: MAIN_C,
  entries: { names: ["__module_init", "__stdout_prepare", "__stdout_char"] },
};
