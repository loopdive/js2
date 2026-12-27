// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4523 — per-instruction type-rule coverage is a POLICY, not a hole.
//
// `checkInstr` in `src/ir/verify.ts` implements type rules for a subset of the
// `IrInstr` union by construction. #4523 decided option (c), a hybrid:
//
//   1. `TYPE_RULE_STATUS` is a `Record` over the whole kind union, so a NEW
//      IR kind cannot be added without classifying it (compile-time gate).
//   2. `checkInstr`'s `default:` arm consults the map, so DELETING an existing
//      rule fails loudly at verify time (this file proves that path fires).
//   3. The `rule-worth-adding:` bucket is the roadmap denominator.
//
// This file is the runtime half: the compile-time gate lives in the `Record`
// type itself, which a type-stripping test runner would not enforce.

import { describe, expect, it } from "vitest";
import { asBlockId, asValueId, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { TYPE_RULE_STATUS, typeRuleCoverageProblem, verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const irIdentities = createTestIrFunctionIdentityFactory("issue-4523-type-rule-coverage");

/**
 * Ratchet floor for the checked-kind count.
 *
 * 16 when #4523 landed; #4603 implemented a real rule for 16 of the 17
 * `rule-worth-adding` kinds, moving the floor to 32. Typed `string.repeat`
 * adds a verifier-owned rule, so the floor is now 33. The 17th
 * (`early.return`) was a misclassification — `verifyIrFunction` has applied
 * its rule since #2856 — and is now `checked-elsewhere`, not a checked arm.
 */
const BASELINE_CHECKED_COUNT = 33;

const checkedKinds = Object.keys(TYPE_RULE_STATUS).filter((k) => TYPE_RULE_STATUS[k as never] === "checked");

/** A minimal valid one-block function whose only instr is a `const` (skipped kind). */
function constFunc(name: string): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "const",
            value: { kind: "i32", value: 1 },
            result: asValueId(0),
            resultType: { kind: "val", val: { kind: "i32" } },
          },
        ],
        terminator: { kind: "return", values: [] as IrValueId[] },
      },
    ],
    exported: false,
    valueCount: 1,
  };
}

/**
 * A minimal valid void function whose only instr is a bare `early.return` —
 * a kind that still legitimately reaches `checkInstr`'s `default:` after
 * #4603, so it can play the desync probe `const` used to play.
 */
function earlyReturnFunc(name: string): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [{ kind: "early.return", value: null, result: null, resultType: null }],
        terminator: { kind: "return", values: [] as IrValueId[] },
      },
    ],
    exported: false,
    valueCount: 0,
  };
}

describe("#4523 TYPE_RULE_STATUS / checkInstr parity", () => {
  it("ratchet: the checked-kind count never decreases", () => {
    expect(checkedKinds.length).toBeGreaterThanOrEqual(BASELINE_CHECKED_COUNT);
  });
});

describe("#4523 desync detection (AC 2 — removing a rule must fail loudly)", () => {
  it("a kind marked checked that reaches default: is reported as a missing rule", () => {
    // This is exactly what `checkInstr`'s default: arm computes when a `case`
    // arm is deleted — the #4070-method proof, executed as a unit.
    const message = typeRuleCoverageProblem("vec.len", "checked");
    expect(message).not.toBeNull();
    expect(message).toContain("vec.len");
    expect(message).toContain("TYPE_RULE_STATUS says checked");
  });

  it("a kind carrying a skip reason legitimately reaches default: (no error)", () => {
    // `if` was in this list until #4603 gave it a rule; `early.return` replaces
    // it as the sample of a kind whose rule lives outside `checkInstr`.
    for (const kind of ["early.return", "try", "throw", "await", "extern.call"] as const) {
      expect(typeRuleCoverageProblem(kind, TYPE_RULE_STATUS[kind]), kind).toBeNull();
    }
  });

  it("a kind absent from the map is reported as a map/union desync", () => {
    const message = typeRuleCoverageProblem("not.a.real.kind" as never, undefined);
    expect(message).not.toBeNull();
    expect(message).toContain("out of sync with the IrInstr union");
  });

  it("end-to-end: the default: arm is wired — a checked-but-unhandled kind errors through verifyIrFunction", () => {
    // The #4070-method proof, as a test rather than a scratch build. Deleting
    // a `case` arm and flipping a kind's status to "checked" are the SAME
    // desync from `default:`'s point of view — both leave a kind the map calls
    // checked with no arm handling it. `const` carried a skip reason until
    // #4603 gave it a real arm, so the probe kind moved to `early.return` —
    // still a `{ skip }` entry (its rule lives in `verifyIrFunction`), so
    // flipping it reproduces the condition without touching production
    // wiring; the entry is restored in `finally`.
    const saved = TYPE_RULE_STATUS["early.return"];
    try {
      TYPE_RULE_STATUS["early.return"] = "checked";
      const messages = verifyIrFunction(earlyReturnFunc("desyncEarlyReturn")).map((e) => e.message);
      expect(messages.some((m) => m.includes("type-rule missing for 'early.return'"))).toBe(true);
      expect(messages.some((m) => m.includes("TYPE_RULE_STATUS says checked"))).toBe(true);
    } finally {
      TYPE_RULE_STATUS["early.return"] = saved;
    }
    // ...and the same function is clean again once the map is consistent.
    expect(verifyIrFunction(constFunc("restoredConst")).map((e) => e.message)).toEqual([]);
  });

  it("an unknown kind is caught even earlier by the lookup in the instruction table (#4070)", () => {
    // Documents the ordering: `directUses` throws before the type-rule pass
    // runs, so `typeRuleCoverageProblem`'s `undefined` branch is a defensive
    // backstop for a map/union desync, not the first line of defence.
    const func: IrFunction = {
      ...irIdentities.next("unmappedKind"),
      params: [],
      resultTypes: [],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [{ kind: "not.a.real.kind", result: null, resultType: null } as never],
          terminator: { kind: "return", values: [] as IrValueId[] },
        },
      ],
      exported: false,
      valueCount: 0,
    };
    expect(() => verifyIrFunction(func)).toThrow(/no row for IR instruction kind not\.a\.real\.kind/);
  });

  it("a valid function produces no coverage errors (no behaviour change for valid IR)", () => {
    expect(verifyIrFunction(constFunc("validNoop")).map((e) => e.message)).toEqual([]);
  });
});
