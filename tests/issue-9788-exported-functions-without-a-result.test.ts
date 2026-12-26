// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9788) A JavaScript function without a result is exported as a function, which a program with timers starts with. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";

it.each([
  "export function f() {}",
  "export function f() { g(); } function g() {}",
  "export function f() { return undefined; }",
])("%s exports a function", async (source) => {
  const { binary } = await compileMulti({ "/entry.js": source }, "/entry.js", {
    target: "standalone",
    allowJs: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary));
  expect((exports.f as () => unknown)()).toBeUndefined();
});

it("runs a timer when its embedder wakes it", async () => {
  const { binary } = await compile("setTimeout(() => { throw 1; }, 5);", { ir: true, target: "standalone" });
  let [now, wake] = [0, 0];
  const env = { __monotonic_now: () => now, __wake_after: (ms: number) => void (wake = ms) };
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary), { env });
  expect(wake).toBe(5);
  now = wake;
  expect(exports.__js2b_resume as () => void).toThrow(WebAssembly.Exception);
}, 60_000);
