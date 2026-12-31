// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileNativeLibraries } from "../scripts/cpython-native64/library.mjs";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { pythonLibraryMain } from "../src/native/python-library-c.js";
import { assemble, nativeProgram } from "./native-helpers.js";

it("links only the declared scalar logarithm ABI when libm is selected", async () => {
  const imported = (name: string, type = "f64") =>
    assemble(`(module (import "libm" "${name}" (func (param ${type}) (result f64))) (func (export "_start")))`);
  const log = await imported("log");
  expect(() => moduleToLlvm(log)).toThrow("libm.log");
  const link = (bytes: Uint8Array) => moduleToLlvm(bytes, undefined, "", "libm");
  expect(link(log)).toContain("declare double @log(double)");
  const other = await imported("other");
  expect(() => link(other)).toThrow("libm.other");
  const wrong = await imported("log", "i32");
  expect(() => link(wrong)).toThrow("other parameters or results");
});

it("refuses a different release before extracting the statistics accelerator", () => {
  expect(() => compileNativeLibraries("def _normal_dist_inv_cdf(p, mu, sigma): return 0")).toThrow(
    "Expected CPython 3.14.6 Lib/statistics.py",
  );
});

it("returns one triple per compiled colorsys call, including after an exception", { timeout: 120_000 }, () => {
  const { binary, main } = compileNativeLibraries();
  // No CPython development files are needed to exercise the generated js2 ABI.
  const program = nativeProgram(
    binary,
    {},
    {
      entries: main.entries,
      text: `
extern void js2___module_init(void);
extern double js2_call_hsv_to_rgb(double, double, double), js2_call_rgb_to_hsv(double, double, double);
extern double js2_take_y(void), js2_take_z(void);
extern struct { u32 tag; u64 values[]; } js2_thrown;
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  js2___module_init();
  double h = js2_call_rgb_to_hsv(0, 0.5, 0.5);
  if (h != 0.5 || js2_take_y() != 1 || js2_take_z() != 0.5 || js2_thrown.tag) return 1;
  js2_call_hsv_to_rgb(__builtin_nan(""), 1, 1);
  if (!js2_thrown.tag) return 2;
  js2_thrown.tag = 0;
  double r = js2_call_hsv_to_rgb(0, 1, 1);
  return r != 1 || js2_take_y() != 0 || js2_take_z() != 0 || js2_thrown.tag;
}
`,
    },
  );
  try {
    expect(program.run()).toMatchObject({ status: 0, stderr: "" });
  } finally {
    program.remove();
  }
  expect(() =>
    pythonLibraryMain(binary, [
      { name: "colorsys", methods: [{ name: "absent", parameters: ["a", "b", "c"], result: "float" }] },
    ]),
  ).toThrow("call_absent");
  const methods = [{ name: "_v", parameters: ["m1", "m2", "hue"], result: "float" as const }];
  expect(() =>
    pythonLibraryMain(binary, [
      { name: "one", methods },
      { name: "two", methods },
    ]),
  ).toThrow("repeated native Python binding");
});
