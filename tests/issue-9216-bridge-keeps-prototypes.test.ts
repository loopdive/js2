// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9216) An export that takes any value brings the value bridge, which must not cost the rest of the program its proofs. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { prototypesArePristine } from "../src/ir/realm/pristine-prototypes.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";
import type { BridgedExport } from "../src/value-bridge-exports.js";
import { handleBridge } from "../src/value-bridge-handles.js";

async function load(source: string) {
  const result = await compile(source, { fileName: "program.js", ir: true, emitWat: true });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { wat: result.wat, api: wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => any> };
}

const PUSH = `export function run() {
  let sum = 0;
  const a = [];
  for (let i = 0; i < 100; i++) a.push(i);
  for (let i = 0; i < a.length; i++) sum += a[i];
  return sum;
}
`;
const ANY = "export function same(x) { return x; }\n";

describe("#9216 the value bridge and the built-in prototypes", () => {
  const same: BridgedExport = {
    exportName: "same",
    localName: "same",
    typedArrays: [undefined],
    slots: [undefined],
    required: 1,
    hasRest: false,
    result: "any",
    plainNumbers: false,
  };
  const { bridge } = handleBridge([same], { program: "./program.js", bridge: "./values.js" }, () => true);
  const parse = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const isIndex = (key: ts.Expression) => ts.isIdentifier(key) && key.text === "i";

  it.each(["Array", "String"] as const)("does not count what the bridge does to %s.prototype", (intrinsic) => {
    const isPristine = (name: string) =>
      prototypesArePristine(intrinsic, [parse("program.js", PUSH), parse(name, bridge)], isIndex);
    expect(isPristine("./__js2b_values.js")).toBe(true);
    expect(isPristine("./values.js")).toBe(false);
  });

  it("has a bridge that stores only in objects it has just made", () => {
    const stores = [...bridge.matchAll(/^function __js2b_(\w+)\(.*\w\[\w+\] = /gm)].map(([, name]) => name);
    expect(stores.filter((name) => !name!.startsWith("put_"))).toEqual(["set"]);
  });

  it("keeps an array of numbers when another export takes any value", async () => {
    const { wat, api } = await load(PUSH + ANY);
    expect(/\(func \$run [\s\S]*?\n {2}\)/.exec(wat)?.[0]).toMatch(/array\.set[\s\S]*f64\.add/);
    expect(api.run!()).toBe(4950);
    expect(api.same!({ a: [1, "b"] })).toEqual({ a: [1, "b"] });
  });

  it("still sees a program that changes a prototype", async () => {
    const { api } = await load(`${ANY}export function patch(k) { Array.prototype[k] = 7; }
      export function hole() { const a = []; a.push(1); let sum = 0; for (let i = 0; i < 2; i++) sum += a[i]; return sum; }`);
    expect(api.hole!()).toBe(NaN);
    api.patch!("1");
    expect(api.hole!()).toBe(8);
  });

  it("changes no prototype when JavaScript passes in an object that names one", async () => {
    const { api } = await load(
      `${ANY}export function hole() { const a = []; a.push(1); let sum = 0; for (let i = 0; i < 2; i++) sum += a[i]; return sum; }`,
    );
    api.same!({ constructor: { prototype: { 1: 7 } }, prototype: { 1: 7 } });
    expect(api.hole!()).toBe(NaN);
  });
});
