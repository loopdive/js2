// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9641) Work that large packages repeated for every call and function: what is done once answers the same.
import { describe, expect, it } from "vitest";
import type { IrType } from "../src/ir/nodes.js";
import { preparedIrCallableSignature, preparedIrTypeKeys } from "../src/ir/program/abi-signatures.js";
import { freezePreparedIrRuntimeValue, freezePreparedIrValue } from "../src/ir/program/data.js";

describe("#9641 freezing what was made of frozen data", () => {
  const source = freezePreparedIrValue({
    functions: [
      { name: "a", body: [1] },
      { name: "b", body: [2] },
    ],
  }) as {
    readonly functions: readonly object[];
  };

  it("freezes the parts that are new", () => {
    const made = { functions: [source.functions[0], { ...source.functions[1], runtime: { ids: ["x"] } }] };
    expect(freezePreparedIrRuntimeValue(made, source)).toBe(made);
    const changed = made.functions[1] as { runtime: { ids: string[] } };
    for (const part of [made, made.functions, changed, changed.runtime, changed.runtime.ids])
      expect(Object.isFrozen(part)).toBe(true);
  });

  it("freezes a shared part that its source did not freeze", () => {
    const shared = { ids: ["x"] };
    freezePreparedIrRuntimeValue({ shared }, { shared });
    expect(Object.isFrozen(shared.ids)).toBe(true);
  });

  it("refuses a function in a new part", () => {
    const made = { functions: [source.functions[0], { run: () => 1 }] };
    expect(() => freezePreparedIrRuntimeValue(made, source)).toThrow("executable functions");
  });
});

it("#9641 spells a type the same when it is asked again", () => {
  const f64: IrType = { kind: "val", val: { kind: "f64" } };
  const text: IrType = { kind: "string" };
  const typeKey = preparedIrTypeKeys();
  const once = preparedIrCallableSignature([f64, text, f64], [text]);
  expect(preparedIrCallableSignature([f64, text, f64], [text], typeKey)).toEqual(once);
  expect(preparedIrCallableSignature([f64, text, f64], [text], typeKey)).toEqual(once);
});
