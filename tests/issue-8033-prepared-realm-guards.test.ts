// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { beforeAll, expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { type BuiltinFunctionRuntime, builtinFunctionRuntime } from "./helpers/native-builtin-functions.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

type Probe = BuiltinFunctionRuntime & Record<"initializations" | "matches" | "heldPrototype", WebAssembly.Global>;
let instantiate: () => Probe;

beforeAll(() => {
  const { fixture: f } = builtinFunctionRuntime(true);
  const kernel = f.kernel!;
  const mod = { ...f.module, globals: [...f.module.globals], exports: [...f.module.exports] };
  const init = counter(mod, "initializations");
  const match = counter(mod, "matches");
  mod.exports.push({
    name: "heldPrototype",
    desc: { kind: "global", index: f.tx.physicalIndex(kernel.globals.objectPrototype) },
  });
  mod.functions = mod.functions.map((fn) => {
    if (fn === kernel.functions.initialize.object) return { ...fn, body: [...init, ...fn.body] };
    if (fn === kernel.functions.match.object) return { ...fn, body: [...match, ...fn.body] };
    // Give the fixture's bare source closure the null-prototype bag normally installed by init-function.
    if (fn.name === "sourceValue")
      return {
        ...fn,
        body: fn.body.map((op) =>
          op.op === "ref.null.extern" ? { op: "call" as const, funcIdx: f.storage.createNull.handle } : op,
        ),
      };
    return fn;
  });
  const compiled = new WebAssembly.Module(emitBinary(mod) as BufferSource);
  instantiate = () => new WebAssembly.Instance(compiled).exports as unknown as Probe;
});

it("skips completed bootstrap and ordinary bag matching while observing live realm state", () => {
  const r = instantiate(),
    base = r.createNull(),
    key = r.hintedKey();
  r.ordinaryDefineData(base, key, 7, 191);
  expect(r.state.value).toBe(0);
  expect(r.bag(base)).toBe(base);
  expect(r.state.value).toBe(2);
  const starts = r.initializations.value,
    matches = r.matches.value;
  expect(starts).toBeGreaterThan(0);
  r.heldPrototype.value = base;
  expect(r.objectPrototype()).toBe(base);
  expect(r.bag(base)).toBe(base);
  expect(r.get(base, key, base)).toEqual([1, 7]);
  expect(r.initializations.value).toBe(starts);
  expect(r.matches.value).toBe(matches);

  r.state.value = 1;
  expect(r.bag(base)).toBe(base);
  expect(r.objectPrototype()).toBe(base);
  expect(r.initializations.value).toBe(starts + 2);
  expect(r.state.value).toBe(1);
  r.state.value = -1;
  for (const read of [
    () => r.bag(base),
    () => r.get(base, key, base),
    () => r.objectPrototype(),
    () => r.realmIdentity(),
  ])
    expect(read).toThrow(WebAssembly.Exception);
});

it("reads live source closure and inherited properties without matching a warm data hit", () => {
  const r = instantiate(),
    parent = r.functionPrototype(),
    source = r.sourceValue(),
    key = r.hintedKey();
  r.defineData(parent, key, 17, 191);
  expect(r.get(source, key, source)).toEqual([1, 17]);
  const inheritedMatches = r.matches.value;
  expect(inheritedMatches).toBeGreaterThan(0);
  expect(r.get(source, key, source)).toEqual([1, 17]);
  expect(r.matches.value).toBe(inheritedMatches);
  r.defineData(source, key, 23, 191);
  expect(r.writeOwn(source, key, 31)).toBe(1);
  const matches = r.matches.value;
  expect(r.get(source, key, source)).toEqual([1, 31]);
  expect(r.matches.value).toBe(matches);
  expect(r.deleteOwn(source, key)).toBe(1);
  expect(r.get(source, key, source)).toEqual([1, 17]);
  r.defineAccessor(parent, key, r.throwTypeError(), r.undefinedValue(), 822);
  expect(() => r.get(source, key, source)).toThrow(WebAssembly.Exception);
});

it("never authorizes forged or foreign metadata through a valid bag and warmed key", () => {
  const r = instantiate(),
    foreign = instantiate(),
    parent = r.functionPrototype(),
    other = foreign.functionPrototype();
  const key = r.hintedKey();
  foreign.defineData(other, key, 29, 191);
  expect(foreign.get(other, key, other)).toEqual([1, 29]);
  r.defineData(parent, key, 17, 191);
  expect(r.get(parent, key, parent)).toEqual([1, 17]);
  for (const invalid of [
    r.clone(parent),
    r.forge(parent, 1),
    r.forge(parent, 2),
    r.forge(parent, 3),
    r.bareMetadata(),
    other,
  ]) {
    expect(r.get(invalid, key, invalid)[0]).toBe(3);
    expect(() => r.bag(invalid)).toThrow(WebAssembly.Exception);
  }
});
