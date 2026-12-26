// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it } from "vitest";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { bodyContents, callersOf, containsAny, holdersOf } from "../src/wasm/physical/body-contents.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";

const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });

describe("#9807 what the code of a function contains", () => {
  const validation = preparedValidationEnabled();
  afterEach(() => setPreparedValidation(validation));

  it("sees nested code, tail calls and functions taken as values", () => {
    const body: NeutralInstr[] = [
      block([call(3), block([{ op: "return_call", funcIdx: 4 }])]),
      { op: "function.value", function: 5 },
    ];
    expect([...bodyContents(body).callees]).toEqual([3, 4]);
    expect([...bodyContents(body).values]).toEqual([5]);
    expect(containsAny(body, "throw", "return_call")).toBe(true);
    expect(containsAny(body, "throw", "record.new")).toBe(false);
  });

  it("finds a callee under its stable handle and under its index", () => {
    // The function with handle 0 stands at position 1.
    const mod = { imports: [], functions: [{}, {}], funcOrdinalToPosition: [1, 0] };
    const storage = mod as unknown as PhysicalModuleStorage<NeutralInstr>;
    const calls = callersOf(storage, new Set([1]));
    expect(calls([call(1)])).toBe(true);
    expect(calls([call(STABLE_FUNC_BASE)])).toBe(true);
    expect(calls([call(0), call(STABLE_FUNC_BASE + 1)])).toBe(false);
    expect(calls([{ op: "function.value", function: 1 }])).toBe(false);
    expect(holdersOf(storage, new Set([1]))([{ op: "function.value", function: STABLE_FUNC_BASE }])).toBe(true);
  });

  it("answers from memory, and with the checks on finds code that changed in place", () => {
    const body: NeutralInstr[] = [{ op: "nop" }];
    setPreparedValidation(false);
    expect(bodyContents(body)).toBe(bodyContents(body));
    body.push({ op: "return" });
    setPreparedValidation(true);
    expect(() => bodyContents(body)).toThrow("changed in place");
  });
});
