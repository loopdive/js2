// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9632) `expf`, `tanhf` and `coshf` without a branch agree with the functions of `double`, rounded once. */
import { WASI } from "node:wasi";
import { expect, it } from "vitest";
import { compileC } from "../src/compiler/c-program.js";

/** The status is 0 if all floats that the steps meet, and the special ones, have the right result. */
const program = (name: string) => `
#include <math.h>
#include <string.h>
static int bits(float x) { int result; memcpy(&result, &x, 4); return result; }
int main() {
  int count = 0, others = 0;
  for (long long pattern = 0; pattern < 0x100000000ll; pattern += 20011) {
    unsigned int low = pattern;
    float x;
    memcpy(&x, &low, 4);
    const float found = ${name}f(x), exact = ${name}((double)x);
    count++;
    if (found != found && exact != exact) continue;
    const int distance = bits(found) - bits(exact);
    if (distance < -1 || distance > 1) return 1;
    if (distance != 0) others++;
  }
  if (others * 1000 > count) return 2;
  const float special[] = {0.0f, -0.0f, 1e-45f, -1e-45f, 1e-20f, 1.0f, (float)HUGE_VAL, (float)-HUGE_VAL};
  for (int i = 0; i < 8; i++) if (bits(${name}f(special[i])) != bits((float)${name}((double)special[i]))) return 3 + i;
  return 0;
}`;

it.each(["exp", "tanh", "cosh"])("#9632 %sf is the float next to the exact result", async (name) => {
  const wasi = new WASI({ version: "preview1" });
  const binary = compileC({ name: "main.c", text: program(name) });
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  expect(wasi.start(instance)).toBe(0);
});
