// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8584) A key of the physical ledger says what the resource is: programs compiled apart agree on it, whatever their
// file is called and in whatever order they use things.
import { afterEach, describe, expect, it, vi } from "vitest";

import { CLOSURE_ROOT_KEY } from "../src/backend/wasmgc/resources/native-closures.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { PhysicalModuleReservations, type TypeReservation } from "../src/wasm/physical/module-reservations.js";

const FUNCTIONS = [
  "var one = function (a) { return a; }; one(1);",
  "var two = function (a, b) { return function () { return b; }; }; two(1, 2)();",
  "function flag(n) { const t = !n; return () => t; } flag(true)();",
  "var list = [3, 1].map(function (v) { return v * 2; }).join();",
];

/** Every type and function a compile reserves, by key, with indices replaced by the keys they stand for. */
async function ledger(fileName: string, source: string) {
  const types: TypeReservation[] = [];
  const functions: { key: string; signature: unknown }[] = [];
  const lifted = new Map<string, unknown>();
  const { reserveType, reserveFunction, internFunctionType } = PhysicalModuleReservations.prototype;
  vi.spyOn(PhysicalModuleReservations.prototype, "reserveType").mockImplementation(function (this: never, ...args) {
    const token = reserveType.apply(this, args);
    types.push(token);
    return token;
  });
  vi.spyOn(PhysicalModuleReservations.prototype, "reserveFunction").mockImplementation(function (this: never, ...args) {
    functions.push({ key: args[0], signature: args[2] });
    return reserveFunction.apply(this, args);
  });
  vi.spyOn(PhysicalModuleReservations.prototype, "internFunctionType").mockImplementation(function (
    this: never,
    ...args
  ) {
    if (args[2]?.startsWith("__fn_wrap_")) lifted.set(args[2].replace(/_type$/, "_struct"), args.slice(0, 2));
    return internFunctionType.apply(this, args);
  });
  const result = await compile(source, {
    fileName,
    allowJs: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    scriptGoal: true,
    sourceMap: false,
    emitWat: false,
    hostBridge: "always",
    exceptionKindExport: true,
    skipSemanticDiagnostics: true,
  });
  vi.restoreAllMocks();
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join("; "));
  new WebAssembly.Instance(new WebAssembly.Module(result.binary), {});
  const keyOf = new Map(types.map((token) => [token.typeIndex, token.key]));
  const text = (value: unknown): string =>
    JSON.stringify(value, (name, part) =>
      name === "name" ? undefined : name === "typeIdx" || name === "superTypeIdx" ? (keyOf.get(part) ?? part) : part,
    );
  return new Map<string, string>([
    ...types.map((token): [string, string] => [
      token.key,
      text([token.object, lifted.get((token.object as { name?: string }).name ?? "")]),
    ]),
    ...functions.map((row): [string, string] => [row.key, text(row.signature)]),
  ]);
}
const closureKeys = (keys: Iterable<string>) => [...keys].filter((key) => key.startsWith("closure-")).sort();

describe("#8584 resource keys from content", () => {
  afterEach(() => vi.restoreAllMocks());

  it("gives one key to one resource in programs compiled apart", async () => {
    const one = await ledger("one.js", FUNCTIONS.join("\n"));
    const two = await ledger("dir/two.js", [...FUNCTIONS].reverse().join("\n"));
    const three = await ledger("three.js", FUNCTIONS[1]!);
    expect(closureKeys(one.keys()).filter((key) => key.startsWith("closure-capture:")).length).toBeGreaterThan(0);
    expect(closureKeys(two.keys())).toEqual(closureKeys(one.keys()));
    expect(closureKeys(one.keys())).toEqual(expect.arrayContaining(closureKeys(three.keys())));
    for (const other of [two, three])
      for (const [key, content] of other) if (one.has(key)) expect([key, one.get(key)]).toEqual([key, content]);
    // Only what belongs to the program itself names its file.
    for (const key of one.keys()) if (!key.startsWith("ir-binding:")) expect(key).not.toContain("one.js");
  });

  it("keeps the brand of a value in the key", async () => {
    const keys = closureKeys((await ledger("brand.js", FUNCTIONS[2]!)).keys());
    expect(keys.filter((key) => key.startsWith("closure-capture:") && key.includes('["boolean",true]'))).toHaveLength(
      1,
    );
  });

  it("reserves one capture struct for two closure shapes that hold the same", async () => {
    const holder = (name: string, inner: string) =>
      `function ${name}() { const held = ${inner}; const get = function () { return held; }; return get; }`;
    const keys = closureKeys(
      (
        await ledger(
          "shapes.js",
          `${holder("a", "function (z) { return z; }")}
           ${holder("b", "function () { return 3; }")}
           if (a()()(4) !== 4 || b()()() !== 3) throw new Error("wrong closure");`,
        )
      ).keys(),
    );
    expect(keys.filter((key) => key.startsWith("closure-capture:"))).toHaveLength(1);
    expect(keys).toContain(CLOSURE_ROOT_KEY);
  });
});
