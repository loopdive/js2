// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const source = `
class Parent {}
class Child extends Parent {}
class Present extends Parent { render() { return this instanceof Present ? "ok" : "wrong receiver"; } }

function invoke(instance) {
  try { return instance.render(); }
  catch (error) { return error.name + "|" + error.message; }
}
export function check(flag) {
  return invoke(flag ? new Present() : new Child());
}
export function computed(key) {
  const object = {};
  try { return object[key](); }
  catch (error) { return error.name + "|" + error.message; }
}
export function direct(value) {
  try { return value(); }
  catch (error) { return error.name + "|" + error.message; }
}
export function sequence() {
  let effects = "";
  const object = { get run() { effects += "get"; return 17; } };
  try { object.run(effects += "arg"); }
  catch (error) { return effects + "|" + error.name + "|" + error.message; }
}
`;

for (const target of ["standalone", "linear"] as const) {
  it(`describes an invalid dynamic call without re-reading the method or its arguments on ${target}`, async () => {
    const result = await compile(source, { ir: true, target, fileName: "control.js", emitWat: false, platform: "web" });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    const run = wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => unknown>;
    const diagnostic = "TypeError|called value is not a function";
    expect(run.check!(false)).toBe(diagnostic);
    expect(run.check!(true)).toBe("ok");
    expect(run.computed!("run")).toBe(diagnostic);
    expect(run.direct!(5)).toBe(diagnostic);
    expect(run.sequence!()).toBe(`getarg|${diagnostic}`);
  });
}
