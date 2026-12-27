// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9904) The entry of a native program that tells what its module did: one line of JSON for each step, on the
// standard output. The module has no imports and starts with `__module_init`. The exports are named in
// `shared/contracts/native-output.ts`; a module lacks those it has no use for.

import { THROWN_SLOT, THROWN_VALUE_EXPORTS } from "../shared/contracts/thrown-value-abi.js";

const SLOTS = Object.values(THROWN_SLOT);

/** The exports that `main` calls if the module has them, and their types in C. */
const OPTIONAL: Readonly<Record<string, readonly [result: string, parameters: string]>> = {
  __drain_microtasks: ["void", "void"],
  [THROWN_VALUE_EXPORTS.kind]: ["u32", "u64 value, u32 slot"],
  [THROWN_VALUE_EXPORTS.unit]: ["u32", "u32 index"],
  __stdout_prepare: ["u32", "void"],
  __stdout_char: ["u32", "u32 index"],
};

const DECLARATIONS = Object.entries(OPTIONAL)
  .map(([name, [result, parameters]]) => `__attribute__((weak)) ${result} js2_${name}(${parameters});`)
  .join("\n");

/** (#10046) Only these become symbols of LLVM. The name of another export need not be a valid one. */
export const calledByMain = (name: string): boolean => name === "__module_init" || Object.hasOwn(OPTIONAL, name);

export const OBSERVED_MAIN_C = `
#include <stdio.h>
#define SLOTS ${SLOTS.length}
#define TIME_LIMIT 60
#define STACK_LIMIT ((rlim_t)256 << 20)
extern struct { u32 tag; u64 values[]; } js2_thrown;
extern const u32 js2_thrown_value;
void js2___module_init(void);
${DECLARATIONS}

/* A thrown value is lost once the module runs again, and a getter of it may throw. */
static int threw(void) { int answer = js2_thrown.tag != 0; js2_thrown.tag = 0; return answer; }
static void write_text(u32 length, u32 (*unit)(u32)) {
  putchar('"');
  for (u32 i = 0; i < length; i++) printf("\\\\u%04x", unit(i) & 0xffff);
  putchar('"');
}
static void write_thrown(void) {
  int has_value = js2_thrown.tag == js2_thrown_value && js2___exn_render_kind && js2___exn_render_char;
  u64 value = js2_thrown.values[0];
  if (!threw()) { fputs("null", stdout); return; }
  printf("{\\"value\\":\\"%llu\\",\\"texts\\":[", (unsigned long long)value);
  for (u32 slot = 0; has_value && slot < SLOTS; slot++) {
    u32 length = js2___exn_render_kind(value, slot);
    if (threw()) break;
    if (slot) putchar(',');
    if ((int32_t)length < 0) fputs("null", stdout);
    else write_text(length, js2___exn_render_char);
  }
  fputs("]}", stdout);
}
static int step(const char *name, void (*run)(void)) {
  if (run) run();
  int stops = js2_thrown.tag != 0;
  printf("{\\"step\\":\\"%s\\",\\"thrown\\":", name);
  write_thrown();
  puts("}");
  fflush(stdout);
  return stops;
}
int main(int argc, char **argv) {
  alarm(TIME_LIMIT);
  struct rlimit stack;
  if (getrlimit(RLIMIT_STACK, &stack) == 0) {
    stack.rlim_cur = stack.rlim_max < STACK_LIMIT ? stack.rlim_max : STACK_LIMIT;
    setrlimit(RLIMIT_STACK, &stack);
  }
  js2_prepare(argc, argv);
  if (step("start", js2___module_init)) return 0;
  step("jobs", js2___drain_microtasks);
  u32 length = js2___stdout_prepare ? js2___stdout_prepare() : 0;
  fputs("{\\"step\\":\\"printed\\",\\"text\\":", stdout);
  write_text(threw() ? 0 : length, js2___stdout_char);
  puts("}");
  return 0;
}
`;
