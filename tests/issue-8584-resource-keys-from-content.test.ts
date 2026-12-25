// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8584) A key of the physical ledger says what the resource is: programs compiled apart agree on it, whatever their
// file is called and in whatever order they use things.
import { afterEach, describe, expect, it, vi } from "vitest";

import { CLOSURE_ROOT_KEY, declareNativeClosureResources } from "../src/backend/wasmgc/resources/native-closures.js";
import type { NativeDeclaredValType } from "../src/runtime/wasmgc/values/native-resource-declaration-types.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import {
  PhysicalModuleReservations,
  type GlobalReservation,
  type TypeReservation,
} from "../src/wasm/physical/module-reservations.js";

const FUNCTIONS = [
  "var one = function (a) { return a; }; one(1);",
  "var two = function (a, b) { return function () { return b; }; }; two(1, 2)();",
  "function flag(n) { const t = !n; return () => t; } flag(true)();",
  "var list = [3, 1].map(function (v) { return v * 2; }).join();",
];

/** Every type, function and global a compile reserves, by key, with the indices of types and globals replaced by the keys
 * they stand for. A function's body is not compared. */
async function ledger(fileName: string, source: string) {
  const types: TypeReservation[] = [];
  const functions: { key: string; signature: unknown }[] = [];
  const globals: GlobalReservation[] = [];
  const lifted = new Map<string, unknown>();
  const { reserveType, reserveFunction, reserveGlobal, internFunctionType } = PhysicalModuleReservations.prototype;
  vi.spyOn(PhysicalModuleReservations.prototype, "reserveType").mockImplementation(function (this: never, ...args) {
    const token = reserveType.apply(this, args);
    types.push(token);
    return token;
  });
  vi.spyOn(PhysicalModuleReservations.prototype, "reserveFunction").mockImplementation(function (this: never, ...args) {
    functions.push({ key: args[0], signature: args[2] });
    return reserveFunction.apply(this, args);
  });
  vi.spyOn(PhysicalModuleReservations.prototype, "reserveGlobal").mockImplementation(function (this: never, ...args) {
    const token = reserveGlobal.apply(this, args);
    globals.push(token);
    return token;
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
      name === "name"
        ? undefined
        : typeof part === "bigint"
          ? `${part}n`
          : name === "typeIdx" || name === "superTypeIdx" || (name === "type" && typeof part === "number")
            ? (keyOf.get(part) ?? part)
            : part?.op === "global.get"
              ? { op: part.op, global: globals[part.index]!.key }
              : part,
    );
  return new Map<string, string>([
    ...types.map((token): [string, string] => [
      token.key,
      text([token.object, lifted.get((token.object as { name?: string }).name ?? "")]),
    ]),
    ...functions.map((row): [string, string] => [row.key, text(row.signature)]),
    ...globals.map((token): [string, string] => [token.key, text(token.object)]),
  ]);
}
const closureKeys = (keys: Iterable<string>) => [...keys].filter((key) => key.startsWith("closure-")).sort();

describe("#8584 resource keys from content", () => {
  afterEach(() => vi.restoreAllMocks());

  it("gives one key to one resource in programs compiled apart", async () => {
    const one = await ledger("one.js", FUNCTIONS.join("\n"));
    const two = await ledger("dir/two.js", [...FUNCTIONS].reverse().join("\n"));
    // With the list: the type of an ordinary object is open in a program with arrays, which are its subtype.
    const three = await ledger("three.js", [FUNCTIONS[1], FUNCTIONS[3]].join("\n"));
    expect(closureKeys(one.keys()).filter((key) => key.startsWith("closure-capture:")).length).toBeGreaterThan(0);
    expect(closureKeys(two.keys())).toEqual(closureKeys(one.keys()));
    expect(closureKeys(one.keys())).toEqual(expect.arrayContaining(closureKeys(three.keys())));
    for (const other of [two, three])
      for (const [key, content] of other) if (one.has(key)) expect([key, one.get(key)]).toEqual([key, content]);
    // Only what belongs to the program itself names its file.
    for (const key of one.keys()) if (!key.startsWith("ir-binding:")) expect(key).not.toContain("one.js");
  });

  it("gives two regular expressions two keys, whatever their position", async () => {
    // The look-ahead keeps both with the interpreter, which reads their words (#8988).
    const letters = "if (!/a+(?=a)/.test('caa')) throw new Error('letters');";
    const classes = "if (/[xyz]b(?=a)/.test('caa')) throw new Error('classes');";
    const one = await ledger("one.js", letters);
    const other = await ledger("other.js", classes);
    const both = await ledger("both.js", `${classes}\n${letters}`);
    const words = (keys: Iterable<string>) => [...keys].filter((key) => key.includes(":regexp:words:")).sort();
    expect(words(one.keys()).length).toBeGreaterThan(0);
    expect(words(other.keys())).not.toEqual(words(one.keys()));
    expect(words(both.keys())).toEqual([...new Set([...words(one.keys()), ...words(other.keys())])].sort());
    for (const single of [one, other])
      for (const key of words(single.keys())) expect(both.get(key)).toBe(single.get(key));
  });

  it("(#8988) gives the search function of a literal a key that names its pattern", async () => {
    const [a, b] = ["/a+/.test('caa');", "/b+/.test('caa');"];
    const direct = (keys: Iterable<string>) => [...keys].filter((key) => /:direct:\[/.test(key)).sort();
    const search = (keys: Iterable<string>) => [...keys].filter((key) => key.includes(":search"));
    const one = await ledger("one.js", a!);
    const other = await ledger("other.js", b!);
    const both = await ledger("both.js", b! + a!);
    expect(direct(one.keys())).toHaveLength(1);
    expect(direct(both.keys())).toEqual([...direct(one.keys()), ...direct(other.keys())]);
    expect(new Set([one, other, both].flatMap((keys) => search(keys.keys()))).size).toBe(3);
  });

  it("(#8640) gives the functions that take a literal's number one key per table, and the rest one key", async () => {
    const letters = "var a = /a+/g; if (a.lastIndex !== 0) throw a;";
    const one = await ledger("one.js", letters);
    const same = await ledger("same.js", `var n = 1; ${letters}`);
    const flags = await ledger("flags.js", letters.replace("/a+/g", "/a+/i"));
    const pattern = await ledger("pattern.js", letters.replace("/a+/g", "/b+/g"));
    const two = await ledger("two.js", `${letters} var b = /b+/g; if (b.lastIndex !== 0) throw b;`);
    const reversed = await ledger("reversed.js", `var b = /b+/g; if (b.lastIndex !== 0) throw b; ${letters}`);
    const numbered = (keys: Iterable<string>) => [...keys].filter((key) => key.includes(":regexp:matcher:")).sort();
    const wrap = (keys: Iterable<string>) => [...keys].filter((key) => key.endsWith(":regexp:wrap"));
    expect(numbered(one.keys())).toHaveLength(2);
    expect(numbered(same.keys())).toEqual(numbered(one.keys()));
    const tables = [one, flags, pattern, two, reversed];
    expect(new Set(tables.flatMap((table) => numbered(table.keys()))).size).toBe(2 * tables.length);
    expect(wrap(one.keys())).toHaveLength(1);
    for (const table of tables) expect(wrap(table.keys())).toEqual(wrap(one.keys()));
  });

  it("keeps the brand of a value in the key", async () => {
    const keys = closureKeys((await ledger("brand.js", FUNCTIONS[2]!)).keys());
    expect(keys.filter((key) => key.startsWith("closure-capture:") && key.includes('["boolean",true]'))).toHaveLength(
      1,
    );
    const cells = [
      ...(
        await ledger("cell.js", "function flip(n) { let t = !n; return () => { t = !t; return t; }; } flip(true)();")
      ).keys(),
    ].filter((key) => key.startsWith("native-source-closures:ref-cell:"));
    expect(cells).toEqual(['native-source-closures:ref-cell:[[["boolean",true],["kind","i32"]]]']);
  });

  it("keeps the brand of a parameter and a result in the wrapper's key", () => {
    const wrapperKey = (type: NativeDeclaredValType) =>
      declareNativeClosureResources({
        startingClosureCounter: 0,
        requests: [
          {
            kind: "signature",
            id: "one",
            allocationMode: "ordinary",
            params: [type],
            results: [type],
            minimumArgumentCount: 1,
          },
        ],
        referenceTypeKeys: [],
      }).signatures[0]!.wrapperKey;
    expect(wrapperKey({ kind: "i32", boolean: true })).not.toBe(wrapperKey({ kind: "i32" }));
    expect(wrapperKey({ kind: "i32", boolean: true })).toBe(wrapperKey({ boolean: true, kind: "i32" }));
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
