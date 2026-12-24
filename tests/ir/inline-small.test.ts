// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Issue #1167b — IR Phase 3b: inline-small (direct IR-to-IR calls).
//
// Covers:
//   1. Unit — single-block non-recursive callee gets inlined.
//   2. Unit — recursive callee is skipped.
//   3. Unit — multi-block callee is skipped.
//   4. Unit — `valueCount` advances past freshly-allocated inlined-value ids.
//   5. End-to-end — a single-block arithmetic helper called from another function:
//      emitted WAT contains no `call $twice`; the compiled wasm still produces
//      the correct results.
//   6. End-to-end — recursive `fib` is NOT inlined at its own call sites;
//      WAT keeps `call $fib`; runtime still correct.
//   7. End-to-end — multi-block non-recursive callee is NOT inlined; WAT
//      keeps the call; runtime still correct.

import { describe, expect, it } from "vitest";

import { compile } from "../../src/index.js";
import {
  asAllocSiteId,
  asAsyncStateId,
  asBlockId,
  asValueId,
  irImportFuncRef,
  irIntrinsicFuncRef,
  irRuntimeFuncRef,
  irSupportFuncRef,
  irUnitFuncRef,
  irVal,
  verifyIrFunction,
  type IrFuncRef,
  type IrFunction,
  type IrInstr,
  type IrType,
  type IrValueId,
} from "../../src/ir/index.js";
import { createIrCountedStringAppendSiteId } from "../../src/ir/strings/counted-string-append-provenance.js";
import { AllocSiteRegistry } from "../../src/ir/alloc-registry.js";
import { IrFunctionBuilder } from "../../src/ir/builder.js";
import { preparedCallPlan } from "../../src/ir/analysis/prepared-call-plan.js";
import { inlineSmall } from "../../src/ir/passes/inline-small.js";
import { IR_STRING_REPEAT_FN } from "../../src/ir/string-runtime.js";
import { createTestIrFunctionIdentityFactory } from "../helpers/ir-identities.js";

const irIdentities = createTestIrFunctionIdentityFactory("ir/inline-small");

// ---------------------------------------------------------------------------
// Unit-test helpers
// ---------------------------------------------------------------------------

function id(n: number): IrValueId {
  return asValueId(n);
}

const F64 = irVal({ kind: "f64" });
const BOOL = irVal({ kind: "i32" });
const STRING: IrType = { kind: "string" };
const REGEXP: IrType = { kind: "extern", className: "RegExp" };

// A tiny single-block, non-recursive callee modelling `abs(x) = x < 0 ? -x : x`.
// 1 param + 4 instrs + return. Well under the 10-instr limit.
function makeAbsCallee(): IrFunction {
  return {
    ...irIdentities.next("abs"),
    params: [{ value: id(0), type: F64, name: "x" }],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          { kind: "const", value: { kind: "f64", value: 0 }, result: id(1), resultType: F64 },
          { kind: "binary", op: "f64.lt", lhs: id(0), rhs: id(1), result: id(2), resultType: BOOL },
          { kind: "unary", op: "f64.neg", rand: id(0), result: id(3), resultType: F64 },
          {
            kind: "select",
            condition: id(2),
            whenTrue: id(3),
            whenFalse: id(0),
            result: id(4),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [id(4)] },
      },
    ],
    exported: false,
    valueCount: 5,
  };
}

function makeStructuredAbsCallee(): IrFunction {
  const base = makeAbsCallee();
  const block = base.blocks[0]!;
  return {
    ...base,
    slots: [{ index: 0, name: "absolute", type: F64 }],
    blocks: [
      {
        ...block,
        instrs: [
          ...block.instrs.slice(0, 2),
          {
            kind: "if.stmt",
            cond: id(2),
            then: [
              block.instrs[2]!,
              { kind: "slot.write", slotIndex: 0, value: id(3), result: null, resultType: null },
            ],
            else: [{ kind: "slot.write", slotIndex: 0, value: id(0), result: null, resultType: null }],
            result: null,
            resultType: null,
          },
          {
            kind: "if",
            cond: id(2),
            then: [{ kind: "slot.read", slotIndex: 0, result: id(4), resultType: F64 }],
            thenValue: id(4),
            else: [{ kind: "slot.read", slotIndex: 0, result: id(5), resultType: F64 }],
            elseValue: id(5),
            result: id(6),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [id(6)] },
      },
    ],
    valueCount: 7,
  };
}

// Caller: `run(n) = abs(n)`. Single-block, single call, returns the result.
function makeRunCaller(callee: IrFunction): IrFunction {
  return {
    ...irIdentities.next("run"),
    params: [{ value: id(0), type: F64, name: "n" }],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "call",
            target: irUnitFuncRef(callee),
            args: [id(0)],
            result: id(1),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [id(1)] },
      },
    ],
    exported: true,
    valueCount: 2,
  };
}

function makeConstantCallee(name: string, value: number): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "const",
            value: { kind: "f64", value },
            result: id(0),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [id(0)] },
      },
    ],
    exported: false,
    valueCount: 1,
  };
}

function makeZeroArgCaller(name: string, target: IrFuncRef, resultType: IrType = F64): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [resultType],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "call",
            target,
            args: [],
            result: id(0),
            resultType,
          },
        ],
        terminator: { kind: "return", values: [id(0)] },
      },
    ],
    exported: false,
    valueCount: 1,
  };
}

function makeImportedBoundaryCallee(name: string): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "call",
            target: irImportFuncRef("host", "read_number"),
            args: [],
            result: id(0),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [id(0)] },
      },
    ],
    exported: false,
    valueCount: 1,
  };
}

function makeRegexpBoundaryCallee(name: string): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [REGEXP],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "extern.regex",
            pattern: "a+",
            flags: "g",
            result: id(0),
            resultType: REGEXP,
          },
        ],
        terminator: { kind: "return", values: [id(0)] },
      },
    ],
    exported: false,
    valueCount: 1,
  };
}

function makeRepeatBoundaryCallee(name: string, counted: boolean): IrFunction {
  const identity = irIdentities.next(name);
  const countedStringAppendSite = counted
    ? createIrCountedStringAppendSiteId({
        sourceId: irIdentities.sourceId,
        ownerUnitId: identity.unitId,
        loopStart: 17,
        loopEnd: 43,
      })
    : undefined;
  return {
    ...identity,
    params: [
      { value: id(0), type: STRING, name: "value" },
      { value: id(1), type: F64, name: "count" },
    ],
    resultTypes: [STRING],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "string.repeat",
            value: id(0),
            count: id(1),
            encodingEvidence: "ascii",
            provider: irIntrinsicFuncRef(IR_STRING_REPEAT_FN),
            ...(countedStringAppendSite ? { countedStringAppendSite } : {}),
            result: id(2),
            resultType: STRING,
            alloc: asAllocSiteId(0),
          },
        ],
        terminator: { kind: "return", values: [id(2)] },
      },
    ],
    exported: false,
    valueCount: 3,
  };
}

function makeRepeatCalleeCaller(name: string, target: IrFunction): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [
      { value: id(0), type: STRING, name: "value" },
      { value: id(1), type: F64, name: "count" },
    ],
    resultTypes: [STRING],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "call",
            target: irUnitFuncRef(target),
            args: [id(0), id(1)],
            result: id(2),
            resultType: STRING,
          },
        ],
        terminator: { kind: "return", values: [id(2)] },
      },
    ],
    exported: false,
    valueCount: 3,
  };
}

function makeRepeatBoundaryCaller(name: string, target: IrFunction, counted: boolean): IrFunction {
  const identity = irIdentities.next(name);
  const countedStringAppendSite = counted
    ? createIrCountedStringAppendSiteId({
        sourceId: irIdentities.sourceId,
        ownerUnitId: identity.unitId,
        loopStart: 51,
        loopEnd: 79,
      })
    : undefined;
  return {
    ...identity,
    params: [
      { value: id(0), type: STRING, name: "value" },
      { value: id(1), type: F64, name: "count" },
    ],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "string.repeat",
            value: id(0),
            count: id(1),
            encodingEvidence: "ascii",
            provider: irIntrinsicFuncRef(IR_STRING_REPEAT_FN),
            ...(countedStringAppendSite ? { countedStringAppendSite } : {}),
            result: id(2),
            resultType: STRING,
            alloc: asAllocSiteId(0),
          },
          {
            kind: "call",
            target: irUnitFuncRef(target),
            args: [],
            result: id(3),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [id(3)] },
      },
    ],
    exported: false,
    valueCount: 4,
  };
}

/** A caller whose sole local-unit call site lives inside a nested IR buffer. */
function makeNestedZeroArgCaller(name: string, target: IrFuncRef): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "const",
            value: { kind: "bool", value: true },
            result: id(0),
            resultType: BOOL,
          },
          {
            kind: "if",
            cond: id(0),
            then: [
              {
                kind: "call",
                target,
                args: [],
                result: id(1),
                resultType: F64,
              },
            ],
            thenValue: id(1),
            else: [
              {
                kind: "const",
                value: { kind: "f64", value: 0 },
                result: id(2),
                resultType: F64,
              },
            ],
            elseValue: id(2),
            result: id(3),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [id(3)] },
      },
    ],
    exported: false,
    valueCount: 4,
  };
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

describe("#1167b — inlineSmall (unit)", () => {
  it("treats counted repeat provenance as a two-sided ownership-transfer barrier", () => {
    const genericCallee = makeRepeatBoundaryCallee("generic-repeat-callee", false);
    const genericCaller = makeRepeatCalleeCaller("generic-repeat-callee-caller", genericCallee);
    const genericResult = inlineSmall({ functions: [genericCallee, genericCaller] });
    const genericCallerAfter = genericResult.functions.find((fn) => fn.unitId === genericCaller.unitId)!;
    expect(genericCallerAfter.blocks[0]!.instrs.some((instr) => instr.kind === "call")).toBe(false);
    expect(genericCallerAfter.blocks[0]!.instrs.some((instr) => instr.kind === "string.repeat")).toBe(true);

    const countedCallee = makeRepeatBoundaryCallee("counted-repeat-callee", true);
    const countedCaller = makeRepeatCalleeCaller("counted-repeat-callee-caller", countedCallee);
    const countedFromResult = inlineSmall({ functions: [countedCallee, countedCaller] });
    const countedCallerAfter = countedFromResult.functions.find((fn) => fn.unitId === countedCaller.unitId)!;
    expect(countedCallerAfter.blocks[0]!.instrs).toHaveLength(1);
    expect(countedCallerAfter.blocks[0]!.instrs[0]).toMatchObject({ kind: "call" });

    const constant = makeConstantCallee("repeat-boundary-constant", 7);
    const genericOwner = makeRepeatBoundaryCaller("generic-repeat-caller", constant, false);
    const genericIntoResult = inlineSmall({ functions: [constant, genericOwner] });
    const genericOwnerAfter = genericIntoResult.functions.find((fn) => fn.unitId === genericOwner.unitId)!;
    expect(genericOwnerAfter.blocks[0]!.instrs.some((instr) => instr.kind === "call")).toBe(false);

    const countedOwner = makeRepeatBoundaryCaller("counted-repeat-caller", constant, true);
    const countedIntoResult = inlineSmall({ functions: [constant, countedOwner] });
    const countedOwnerAfter = countedIntoResult.functions.find((fn) => fn.unitId === countedOwner.unitId)!;
    expect(countedOwnerAfter).toBe(countedOwner);
    expect(countedOwnerAfter.blocks[0]!.instrs.some((instr) => instr.kind === "call")).toBe(true);

    const runtimeOwnerBase = makeRepeatBoundaryCaller("runtime-counted-repeat-caller", constant, false);
    const runtimeRepeat = runtimeOwnerBase.blocks[0]!.instrs.find((instr) => instr.kind === "string.repeat");
    if (!runtimeRepeat || runtimeRepeat.kind !== "string.repeat")
      throw new Error("fixture lost generic runtime repeat");
    const runtimeOwner: IrFunction = {
      ...runtimeOwnerBase,
      asyncRuntime: {
        kind: "standalone-native-wasmgc",
        adapters: [],
        states: [
          {
            id: asAsyncStateId(0),
            body: [
              {
                ...runtimeRepeat,
                countedStringAppendSite: createIrCountedStringAppendSiteId({
                  sourceId: irIdentities.sourceId,
                  ownerUnitId: runtimeOwnerBase.unitId,
                  loopStart: 91,
                  loopEnd: 117,
                }),
              },
            ],
            terminator: { kind: "complete" },
          },
        ],
      },
    };
    const runtimeIntoResult = inlineSmall({ functions: [constant, runtimeOwner] });
    const runtimeOwnerAfter = runtimeIntoResult.functions.find((fn) => fn.unitId === runtimeOwner.unitId)!;
    expect(runtimeOwnerAfter).toBe(runtimeOwner);
    expect(runtimeOwnerAfter.blocks[0]!.instrs.some((instr) => instr.kind === "call")).toBe(true);
  });

  it("inlines a single-block non-recursive callee", () => {
    const callee = makeAbsCallee();
    const caller = makeRunCaller(callee);
    const out = inlineSmall({ functions: [callee, caller] });
    expect(out).not.toBe({ functions: [callee, caller] }); // module changed

    // callee is unchanged; caller had its call replaced.
    const newCaller = out.functions[1]!;
    expect(newCaller).not.toBe(caller);
    expect(newCaller.blocks).toHaveLength(1);

    const block = newCaller.blocks[0]!;
    // No `call` instruction remains.
    expect(block.instrs.find((i) => i.kind === "call")).toBeUndefined();
    // The 4 callee instructions are now spliced in.
    expect(block.instrs).toHaveLength(4);
    expect(block.instrs[0]!.kind).toBe("const");
    expect(block.instrs[1]!.kind).toBe("binary");
    expect(block.instrs[2]!.kind).toBe("unary");
    expect(block.instrs[3]!.kind).toBe("select");

    // valueCount advanced to include fresh ids for the 4 inlined results.
    // Original caller valueCount was 2; we allocate 4 fresh ids → 6.
    expect(newCaller.valueCount).toBe(6);

    // Verify invariants hold on the inlined function.
    expect(verifyIrFunction(newCaller)).toEqual([]);
  });

  it("operands of inlined instructions are rewired to caller SSA ids", () => {
    const callee = makeAbsCallee();
    const caller = makeRunCaller(callee);
    const out = inlineSmall({ functions: [callee, caller] });
    const newCaller = out.functions[1]!;
    const block = newCaller.blocks[0]!;

    // Binary's lhs is the callee's param `x` → must be mapped to the caller's
    // arg (id(0) in caller). The select operand for `whenFalse` likewise maps
    // to id(0). The `rand` in unary is also callee's x → id(0).
    const binary = block.instrs[1]!;
    if (binary.kind !== "binary") throw new Error("expected binary");
    expect(binary.lhs).toBe(id(0));

    const unary = block.instrs[2]!;
    if (unary.kind !== "unary") throw new Error("expected unary");
    expect(unary.rand).toBe(id(0));

    const sel = block.instrs[3]!;
    if (sel.kind !== "select") throw new Error("expected select");
    expect(sel.whenFalse).toBe(id(0));
  });

  it("clones structured arm definitions and slots independently at each call site", () => {
    const callee = makeStructuredAbsCallee();
    const base = makeRunCaller(callee);
    const block = base.blocks[0]!;
    const caller: IrFunction = {
      ...base,
      slots: [{ index: 0, name: "caller", type: F64 }],
      blocks: [
        {
          ...block,
          instrs: [
            block.instrs[0]!,
            { kind: "call", target: irUnitFuncRef(callee), args: [id(1)], result: id(2), resultType: F64 },
            { kind: "binary", op: "f64.add", lhs: id(1), rhs: id(2), result: id(3), resultType: F64 },
          ],
          terminator: { kind: "return", values: [id(3)] },
        },
      ],
      valueCount: 4,
    };
    expect(verifyIrFunction(callee)).toEqual([]);
    const inlined = inlineSmall({ functions: [callee, caller] }).functions[1]!;
    expect(verifyIrFunction(inlined)).toEqual([]);
    expect(inlined.slots?.map(({ index }) => index)).toEqual([0, 1, 2]);
    const instructions = inlined.blocks[0]!.instrs;
    const values = instructions.filter((instr) => instr.kind === "if");
    const writes = instructions.filter((instr) => instr.kind === "if.stmt");
    expect(instructions.some((instr) => instr.kind === "call")).toBe(false);
    expect(values).toHaveLength(2);
    expect(writes).toHaveLength(2);
    for (const [site, slotIndex] of [1, 2].entries()) {
      const result = values[site]!;
      expect(result.then).toEqual([
        expect.objectContaining({ kind: "slot.read", slotIndex, result: result.thenValue }),
      ]);
      expect(result.else).toEqual([
        expect.objectContaining({ kind: "slot.read", slotIndex, result: result.elseValue }),
      ]);
      expect(writes[site]!.then[1]).toMatchObject({ kind: "slot.write", slotIndex });
      expect(writes[site]!.else[0]).toMatchObject({ kind: "slot.write", slotIndex });
    }
    expect(instructions.at(-1)).toMatchObject({ kind: "binary", lhs: values[0]!.result, rhs: values[1]!.result });
  });

  it.each(["structured", "CFG"] as const)("forks %s arm allocations with their own call-site provenance", (form) => {
    const registry = new AllocSiteRegistry();
    const calleeIdentity = irIdentities.next("allocate");
    const callerIdentity = irIdentities.next("run");
    const site = (donorUnitId: IrFunction["unitId"], start: number) =>
      ({
        line: 1,
        column: start,
        origin: {
          kind: "source",
          point: {
            sourceId: irIdentities.sourceId,
            donorUnitId,
            analyzed: { start, end: start + 1 },
            original: { start, end: start + 1 },
            mapping: "exact",
          },
        },
      }) as const;
    const donorSite = site(calleeIdentity.unitId, 10);
    const callSites = [site(callerIdentity.unitId, 30), site(callerIdentity.unitId, 50)];
    const calleeBuilder = new IrFunctionBuilder(calleeIdentity, [STRING], false, registry, undefined, true);
    const calleeCondition = calleeBuilder.addParam("cond", BOOL);
    const fallback = calleeBuilder.addParam("fallback", STRING);
    calleeBuilder.openBlock();
    calleeBuilder.withSourceSite(donorSite, () => {
      if (form === "structured") {
        const answer = calleeBuilder.emitIfElseValue(
          calleeCondition,
          () => calleeBuilder.emitStringConst("chosen"),
          () => fallback,
          STRING,
        );
        calleeBuilder.terminate({ kind: "return", values: [answer] });
      } else {
        const then = calleeBuilder.reserveBlockId();
        const otherwise = calleeBuilder.reserveBlockId();
        calleeBuilder.terminate({
          kind: "br_if",
          condition: calleeCondition,
          ifTrue: { target: then, args: [] },
          ifFalse: { target: otherwise, args: [] },
        });
        calleeBuilder.openReservedBlock(then, []);
        calleeBuilder.terminate({ kind: "return", values: [calleeBuilder.emitStringConst("chosen")] });
        calleeBuilder.openReservedBlock(otherwise, []);
        calleeBuilder.terminate({ kind: "return", values: [fallback] });
      }
    });
    const callee = calleeBuilder.finish();
    expect(verifyIrFunction(callee)).toEqual([]);
    const donor = callee.blocks[0]!.instrs[0];
    const allocation = donor?.kind === "if" ? donor.then[0] : callee.blocks[1]!.instrs[0];
    const donorAllocation = allocation!.alloc!;

    const callerBuilder = new IrFunctionBuilder(callerIdentity, [STRING], true, registry, undefined, true);
    const condition = callerBuilder.addParam("cond", BOOL);
    const fallbackArgument = callerBuilder.addParam("fallback", STRING);
    callerBuilder.openBlock();
    const copies = callSites.map((callSite) =>
      callerBuilder.withSourceSite(
        callSite,
        () => callerBuilder.emitCall(irUnitFuncRef(callee), [condition, fallbackArgument], STRING)!,
      ),
    );
    callerBuilder.withSourceSite(callSites[1]!, () => {
      const combined = callerBuilder.emitStringConcat(copies[0]!, copies[1]!);
      callerBuilder.terminate({ kind: "return", values: [combined] });
    });
    const caller = callerBuilder.finish();

    const inlined = inlineSmall({ functions: [callee, caller] }, registry, { cfg: true }).functions[1]!;
    expect(verifyIrFunction(inlined)).toEqual([]);
    const forks = inlined.blocks[0]!.instrs.filter((instr) => instr.kind === "if").map((instr) => instr.then[0]!);
    expect(forks).toHaveLength(2);
    expect(new Set([donorAllocation, ...forks.map((instr) => instr.alloc)]).size).toBe(3);
    for (const [index, fork] of forks.entries()) {
      const expected = {
        ...donorSite,
        origin: { ...donorSite.origin, inlinedAt: [callSites[index]!.origin.point] },
      };
      expect(fork.site).toEqual(expected);
      expect(registry.resolve(fork.alloc!)?.origin).toEqual(expected);
    }
    expect(registry.resolve(donorAllocation)?.origin).toEqual(donorSite);
  });

  it("copies a function whose own call was replaced with a live allocation site for that call", () => {
    const registry = new AllocSiteRegistry();
    const build = (name: string, body: (builder: IrFunctionBuilder) => IrValueId): IrFunction => {
      const builder = new IrFunctionBuilder(irIdentities.next(name), [STRING], false, registry);
      builder.openBlock();
      builder.terminate({ kind: "return", values: [body(builder)] });
      return builder.finish();
    };
    const callOf = (callee: IrFunction) => (builder: IrFunctionBuilder) =>
      builder.emitCall(irUnitFuncRef(callee), [], STRING)!;
    const text = build("text", (builder) => builder.emitStringConst("chosen"));
    const middle = build("middle", callOf(text));
    const outer = build("outer", callOf(middle));
    const replaced = [middle, outer].map((fn) => fn.blocks[0]!.instrs[0]!.alloc!);

    const [, copied, chained] = inlineSmall({ functions: [text, middle, outer] }, registry).functions;
    expect(copied!.blocks[0]!.instrs[0]).toMatchObject({ kind: "string.const" });
    const call = chained!.blocks[0]!.instrs[0]!;
    expect(call.kind).toBe("call");
    expect(registry.resolve(call.alloc!)).not.toBeNull();
    expect(replaced.map((site) => registry.resolve(site))).toEqual([null, null]);
  });

  it("counts both arms against the callee size budget", () => {
    const base = makeStructuredAbsCallee();
    const block = base.blocks[0]!;
    const branch = block.instrs[3]!;
    if (branch.kind !== "if") throw new Error("fixture must end in a value-producing if");
    const oversized: IrFunction = {
      ...base,
      blocks: [
        {
          ...block,
          instrs: [
            ...block.instrs.slice(0, -1),
            {
              ...branch,
              else: [
                ...branch.else,
                { kind: "unary", op: "f64.neg", rand: id(5), result: id(7), resultType: F64 },
                { kind: "unary", op: "f64.abs", rand: id(7), result: id(8), resultType: F64 },
                { kind: "binary", op: "f64.add", lhs: id(5), rhs: id(8), result: id(9), resultType: F64 },
              ],
              elseValue: id(9),
            },
          ],
        },
      ],
      valueCount: 10,
    };
    expect(verifyIrFunction(oversized)).toEqual([]);
    const caller = makeRunCaller(oversized);
    expect(inlineSmall({ functions: [oversized, caller] }).functions[1]).toBe(caller);
  });

  it("uses a separate budget for a proven hot multi-arm Unit while leaving cold sites alone", () => {
    const base = makeStructuredAbsCallee();
    const block = base.blocks[0]!;
    if (block.terminator.kind !== "return") throw new Error("expected value-returning fixture");
    let last = block.terminator.values[0]!;
    let next = base.valueCount;
    const tail: IrFunction["blocks"][number]["instrs"][number][] = [];
    for (let i = 0; i < 12; i++) {
      const result = id(next++);
      tail.push({ kind: "binary", op: "f64.add", lhs: last, rhs: id(0), result, resultType: F64 });
      last = result;
    }
    const callee: IrFunction = {
      ...base,
      valueCount: next,
      blocks: [{ ...block, instrs: [...block.instrs, ...tail], terminator: { kind: "return", values: [last] } }],
    };
    const hot = makeRunCaller(callee),
      cold = makeRunCaller(callee);
    const mod = { functions: [callee, hot, cold] };
    expect(inlineSmall(mod, undefined, { cfg: true })).toBe(mod);
    const hotCalls = preparedCallPlan(mod.functions, (fn) => (fn === hot ? 1000 : 16));
    const optimized = inlineSmall(mod, undefined, { cfg: true, hotCalls });
    const inlined = optimized.functions[1]!;
    expect(optimized.functions[0]).toBe(callee);
    expect(optimized.functions[2]).toBe(cold);
    expect(inlined.blocks[0]!.instrs.some((instr) => instr.kind === "call")).toBe(false);
    expect(inlined.blocks[0]!.instrs.some((instr) => instr.kind === "if")).toBe(true);
    expect(inlined.blocks[0]!.instrs.length).toBeGreaterThan(10);
    expect(verifyIrFunction(inlined)).toEqual([]);
  });

  it("counts nested local call sites and preserves a shared imported capability boundary", () => {
    const callee = makeImportedBoundaryCallee("host-backed");
    const directCaller = makeZeroArgCaller("direct", irUnitFuncRef(callee));
    const nestedCaller = makeNestedZeroArgCaller("nested", irUnitFuncRef(callee));
    const mod = { functions: [callee, directCaller, nestedCaller] };

    // The nested caller is independently non-inlinable, but its call site
    // still counts: duplicating the imported boundary into the direct caller
    // would turn one shared host boundary into two copies.
    const out = inlineSmall(mod);
    expect(out).toBe(mod);
    expect(directCaller.blocks[0]!.instrs[0]).toMatchObject({
      kind: "call",
      target: { binding: { kind: "unit", unitId: callee.unitId } },
    });
  });

  it("still inlines an imported capability boundary at its only local call site", () => {
    const callee = makeImportedBoundaryCallee("single-host-backed");
    const caller = makeZeroArgCaller("single-direct", irUnitFuncRef(callee));

    const out = inlineSmall({ functions: [callee, caller] });
    const newCaller = out.functions[1]!;
    expect(newCaller).not.toBe(caller);
    expect(newCaller.blocks[0]!.instrs).toHaveLength(1);
    expect(newCaller.blocks[0]!.instrs[0]).toMatchObject({
      kind: "call",
      target: { binding: { kind: "import", module: "host", field: "read_number" } },
    });
    expect(verifyIrFunction(newCaller)).toEqual([]);
  });

  it("preserves a shared extern.* boundary", () => {
    const callee = makeRegexpBoundaryCallee("regexp-boundary");
    const left = makeZeroArgCaller("regexp-left", irUnitFuncRef(callee), REGEXP);
    const right = makeZeroArgCaller("regexp-right", irUnitFuncRef(callee), REGEXP);
    const mod = { functions: [callee, left, right] };

    expect(inlineSmall(mod)).toBe(mod);
  });

  it("still inlines an extern.* boundary at its only local call site", () => {
    const callee = makeRegexpBoundaryCallee("single-regexp-boundary");
    const caller = makeZeroArgCaller("single-regexp", irUnitFuncRef(callee), REGEXP);

    const out = inlineSmall({ functions: [callee, caller] });
    const newCaller = out.functions[1]!;
    expect(newCaller).not.toBe(caller);
    expect(newCaller.blocks[0]!.instrs).toHaveLength(1);
    expect(newCaller.blocks[0]!.instrs[0]!.kind).toBe("extern.regex");
    expect(verifyIrFunction(newCaller)).toEqual([]);
  });

  it("still inlines a pure callee at multiple local call sites", () => {
    const callee = makeConstantCallee("shared-pure", 29);
    const left = makeZeroArgCaller("pure-left", irUnitFuncRef(callee));
    const right = makeZeroArgCaller("pure-right", irUnitFuncRef(callee));

    const out = inlineSmall({ functions: [callee, left, right] });
    for (const newCaller of out.functions.slice(1)) {
      expect(newCaller.blocks[0]!.instrs).toHaveLength(1);
      expect(newCaller.blocks[0]!.instrs[0]!.kind).toBe("const");
      expect(newCaller.blocks[0]!.instrs.some((instr) => instr.kind === "call")).toBe(false);
      expect(verifyIrFunction(newCaller)).toEqual([]);
    }
  });

  it("skips a recursive callee", () => {
    // `rec(x) = rec(x)` — trivially recursive, single-block, returns via
    // the recursive call's result. canInline must reject it.
    const recIdentity = irIdentities.next("rec");
    const rec: IrFunction = {
      ...recIdentity,
      params: [{ value: id(0), type: F64, name: "x" }],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            {
              kind: "call",
              target: irUnitFuncRef(recIdentity),
              args: [id(0)],
              result: id(1),
              resultType: F64,
            },
          ],
          terminator: { kind: "return", values: [id(1)] },
        },
      ],
      exported: false,
      valueCount: 2,
    };
    const caller: IrFunction = {
      ...irIdentities.next("run"),
      params: [{ value: id(0), type: F64, name: "n" }],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            {
              kind: "call",
              target: irUnitFuncRef(rec),
              args: [id(0)],
              result: id(1),
              resultType: F64,
            },
          ],
          terminator: { kind: "return", values: [id(1)] },
        },
      ],
      exported: true,
      valueCount: 2,
    };
    const out = inlineSmall({ functions: [rec, caller] });
    // Nothing changed — both references are the same.
    expect(out.functions[0]).toBe(rec);
    expect(out.functions[1]).toBe(caller);
  });

  it.each(["self", "mutual"])("keeps a call when a structured arm creates a %s cycle", (cycle) => {
    const base = makeAbsCallee();
    const recIdentity = irIdentities.next("rec");
    const peerIdentity = irIdentities.next("peer");
    const block = base.blocks[0]!;
    const rec: IrFunction = {
      ...base,
      ...recIdentity,
      blocks: [
        {
          ...block,
          instrs: [
            ...block.instrs.slice(0, 2),
            {
              kind: "if",
              cond: id(2),
              then: [
                block.instrs[2]!,
                {
                  kind: "call",
                  target: irUnitFuncRef(cycle === "self" ? recIdentity : peerIdentity),
                  args: [id(3)],
                  result: id(4),
                  resultType: F64,
                },
              ],
              thenValue: id(4),
              else: [],
              elseValue: id(0),
              result: id(5),
              resultType: F64,
            },
          ],
          terminator: { kind: "return", values: [id(5)] },
        },
      ],
      valueCount: 6,
    };
    const peer = { ...makeRunCaller(rec), ...peerIdentity, exported: false };
    const caller = makeRunCaller(rec);
    const functions = cycle === "self" ? [rec, caller] : [rec, peer, caller];
    for (const fn of functions) expect(verifyIrFunction(fn)).toEqual([]);

    const module = { functions };
    expect(inlineSmall(module)).toBe(module);
  });

  it("uses exact unit identities when duplicate display names include a recursive function", () => {
    const exactTarget = makeConstantCallee("same", 11);
    const recursiveIdentity = irIdentities.next("same");
    const recursive: IrFunction = {
      ...recursiveIdentity,
      params: [],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            {
              kind: "call",
              target: irUnitFuncRef(recursiveIdentity),
              args: [],
              result: id(0),
              resultType: F64,
            },
          ],
          terminator: { kind: "return", values: [id(0)] },
        },
      ],
      exported: false,
      valueCount: 1,
    };
    const caller = makeZeroArgCaller("run-exact", irUnitFuncRef(exactTarget));

    const out = inlineSmall({ functions: [exactTarget, recursive, caller] });
    const newCaller = out.functions[2]!;
    expect(newCaller).not.toBe(caller);
    expect(newCaller.blocks[0]!.instrs).toEqual([
      {
        kind: "const",
        value: { kind: "f64", value: 11 },
        result: id(1),
        resultType: F64,
      },
    ]);
    expect(verifyIrFunction(newCaller)).toEqual([]);

    // Recursion belongs only to the other same-labelled unit.
    expect(out.functions[1]).toBe(recursive);
    expect(recursive.blocks[0]!.instrs[0]).toMatchObject({
      kind: "call",
      target: { binding: { kind: "unit", unitId: recursive.unitId } },
    });
  });

  it("does not treat provider bindings as local units with matching display names", () => {
    const local = makeConstantCallee("provider", 23);
    const providerTargets: readonly IrFuncRef[] = [
      irImportFuncRef("env", "provider"),
      irRuntimeFuncRef("provider"),
      irIntrinsicFuncRef("provider"),
      irSupportFuncRef(local.unitId, "provider-test", "provider"),
    ];
    const callers = providerTargets.map((target, index) => makeZeroArgCaller(`provider-caller-${index}`, target));
    const mod = { functions: [local, ...callers] };

    expect(inlineSmall(mod)).toBe(mod);
  });

  it("keeps the single-block default and enables a Prepared branch chain explicitly", () => {
    const multi: IrFunction = {
      ...irIdentities.next("two"),
      params: [{ value: id(0), type: F64, name: "x" }],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [],
          terminator: { kind: "br", branch: { target: asBlockId(1), args: [] } },
        },
        {
          id: asBlockId(1),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [],
          terminator: { kind: "return", values: [id(0)] },
        },
      ],
      exported: false,
      valueCount: 1,
    };
    const caller: IrFunction = {
      ...irIdentities.next("run"),
      params: [{ value: id(0), type: F64, name: "n" }],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            {
              kind: "call",
              target: irUnitFuncRef(multi),
              args: [id(0)],
              result: id(1),
              resultType: F64,
            },
          ],
          terminator: { kind: "return", values: [id(1)] },
        },
      ],
      exported: true,
      valueCount: 2,
    };
    const out = inlineSmall({ functions: [multi, caller] });
    expect(out.functions[0]).toBe(multi);
    expect(out.functions[1]).toBe(caller);
    const prepared = inlineSmall({ functions: [multi, caller] }, undefined, { cfg: true }).functions[1]!;
    expect(verifyIrFunction(prepared)).toEqual([]);
    expect(prepared.blocks[0]!.instrs).toEqual([]);
    expect(prepared.blocks[0]!.terminator).toEqual({ kind: "return", values: [id(0)] });
  });

  it.each([
    [0, true],
    [1, true],
    [2, true],
    [1, false],
  ] as const)(
    "inlines a simple diamond with join arity %i, unless it joins two values (both arms write the slot: %s)",
    (arity, bothWrite) => {
      const b = new IrFunctionBuilder(irIdentities.next("diamond"), [F64]);
      const condition = b.addParam("condition", BOOL);
      const leftValue = b.addParam("left", F64);
      const rightValue = b.addParam("right", F64);
      const slot = b.declareSlot("effect", { kind: "f64" });
      b.openBlock();
      const left = b.reserveBlockId();
      const right = b.reserveBlockId();
      const join = b.reserveBlockId();
      b.terminate({
        kind: "br_if",
        condition,
        ifTrue: { target: left, args: [] },
        ifFalse: { target: right, args: [] },
      });
      b.openReservedBlock(left, []);
      b.emitSlotWrite(slot, leftValue);
      b.terminate({ kind: "br", branch: { target: join, args: Array(arity).fill(leftValue) } });
      b.openReservedBlock(right, []);
      if (bothWrite) b.emitSlotWrite(slot, rightValue);
      b.terminate({ kind: "br", branch: { target: join, args: Array(arity).fill(rightValue) } });
      b.openReservedBlock(join, Array(arity).fill(F64));
      const effect = b.emitSlotRead(slot);
      const result = b.emitBinary("f64.add", effect, arity ? b.blockArg(0) : leftValue, F64);
      b.terminate({ kind: "return", values: [result] });
      const callee = b.finish();

      const builder = new IrFunctionBuilder(irIdentities.next("call-diamond"), [F64]);
      const args = callee.params.map(({ name, type }) => builder.addParam(name, type));
      builder.openBlock();
      builder.terminate({ kind: "return", values: [builder.emitCall(irUnitFuncRef(callee), args, F64)!] });
      const caller = builder.finish();
      expect(verifyIrFunction(callee)).toEqual([]);
      const inlined = inlineSmall({ functions: [callee, caller] }, undefined, { cfg: true }).functions[1]!;
      expect(verifyIrFunction(inlined)).toEqual([]);
      if (arity === 2) {
        expect(inlined).toBe(caller);
        return;
      }
      const [branch, load, add] = inlined.blocks[0]!.instrs;
      expect(branch).toMatchObject({
        kind: arity ? "if" : "if.stmt",
        then: [{ kind: "slot.write", value: args[1] }],
        else: bothWrite ? [{ kind: "slot.write", value: args[2] }] : [],
      });
      expect(load).toMatchObject({ kind: "slot.read" });
      expect(add).toMatchObject({ kind: "binary", lhs: load!.result, rhs: arity ? branch!.result : args[1] });
      expect(inlined.blocks[0]!.instrs).toHaveLength(3);
    },
  );

  it.each(["backedge", "unreachable"] as const)("keeps unsupported CFG exits (%s) symbolic", (kind) => {
    const b = new IrFunctionBuilder(irIdentities.next("cfg-boundary"), [F64]);
    const condition = b.addParam("condition", BOOL);
    b.openBlock();
    const tail = b.reserveBlockId();
    const ordinary = b.reserveBlockId();
    b.terminate({ kind: "br", branch: { target: tail, args: [] } });
    b.openReservedBlock(tail, []);
    b.terminate(
      kind === "backedge"
        ? { kind: "br_if", condition, ifTrue: { target: tail, args: [] }, ifFalse: { target: ordinary, args: [] } }
        : {
            kind: "br_if",
            condition,
            ifTrue: { target: ordinary, args: [] },
            ifFalse: { target: b.reserveBlockId(), args: [] },
          },
    );
    b.openReservedBlock(ordinary, []);
    b.terminate({ kind: "return", values: [b.emitConst({ kind: "f64", value: 1 }, F64)] });
    if (kind === "unreachable") {
      b.openReservedBlock(asBlockId(3), []);
      b.terminate({ kind: "unreachable" });
    }
    const callee = b.finish();
    const builder = new IrFunctionBuilder(irIdentities.next("cfg-boundary-user"), [F64]);
    const param = builder.addParam("condition", BOOL);
    builder.openBlock();
    builder.terminate({ kind: "return", values: [builder.emitCall(irUnitFuncRef(callee), [param], F64)!] });
    const caller = builder.finish();
    expect(verifyIrFunction(callee)).toEqual([]);
    expect(inlineSmall({ functions: [callee, caller] }, undefined, { cfg: true }).functions[1]).toBe(caller);
  });

  it("skips callees larger than the instruction budget", () => {
    // One more than the budget; the constant they start from does not count.
    const instrs: IrInstr[] = [{ kind: "const", value: { kind: "f64", value: 1 }, result: id(0), resultType: F64 }];
    for (let i = 0; i < 11; i++) {
      instrs.push({ kind: "unary", op: "f64.neg", rand: id(i), result: id(i + 1), resultType: F64 });
    }
    const large: IrFunction = {
      ...irIdentities.next("large"),
      params: [],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs,
          terminator: { kind: "return", values: [id(11)] },
        },
      ],
      exported: false,
      valueCount: 12,
    };
    const caller: IrFunction = {
      ...irIdentities.next("run"),
      params: [],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [
            {
              kind: "call",
              target: irUnitFuncRef(large),
              args: [],
              result: id(0),
              resultType: F64,
            },
          ],
          terminator: { kind: "return", values: [id(0)] },
        },
      ],
      exported: true,
      valueCount: 1,
    };
    const out = inlineSmall({ functions: [large, caller] });
    expect(out.functions[1]).toBe(caller);
  });

  it("returns the same module reference when nothing is inlinable", () => {
    const only: IrFunction = {
      ...irIdentities.next("f"),
      params: [{ value: id(0), type: F64, name: "n" }],
      resultTypes: [F64],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [],
          terminator: { kind: "return", values: [id(0)] },
        },
      ],
      exported: true,
      valueCount: 1,
    };
    const mod = { functions: [only] };
    const out = inlineSmall(mod);
    expect(out).toBe(mod);
  });
});

// ---------------------------------------------------------------------------
// End-to-end — compile through the IR path and inspect WAT + runtime.
// ---------------------------------------------------------------------------

/**
 * Return the full textual block `(func $NAME ...)` from a WAT module. The
 * emitted WAT uses numeric indices for `call` operands (e.g. `call 26`), so
 * to decide whether the caller body contains a call we isolate the caller's
 * parenthesised body and scan for a `call ` token inside it.
 */
function extractFuncBody(wat: string, name: string): string {
  const marker = `(func $${name}`;
  const start = wat.indexOf(marker);
  if (start < 0) return "";
  let depth = 0;
  for (let i = start; i < wat.length; i++) {
    const ch = wat[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return wat.slice(start, i + 1);
    }
  }
  return wat.slice(start);
}

describe("#1167b — inlineSmall (end-to-end)", () => {
  it("inlines a single-block helper: run body has no `call`", async () => {
    const source = `
      function twice(x: number): number { return x * 2; }
      export function run(n: number): number { return twice(n); }
    `;
    const result = await compile(source, { experimentalIR: true, nativeStrings: true, emitWat: true });
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);

    // After inlining, `run`'s Wasm body should no longer contain a `call`.
    // Other module-level helpers (`$__str_*`) contain calls of their own,
    // so we scope the check to the `$run` function body.
    const runBody = extractFuncBody(result.wat, "run");
    expect(runBody).not.toBe("");
    expect(runBody).not.toContain("call ");

    const { instance } = await WebAssembly.instantiate(result.binary, {
      env: {
        console_log_number: () => {},
        console_log_string: () => {},
        console_log_bool: () => {},
      },
    });
    const run = (instance.exports as Record<string, (n: number) => number>).run;
    expect(run(3)).toBe(6);
    expect(run(-4)).toBe(-8);
    expect(run(0)).toBe(0);
  });

  it("inlines a structured branch through the Prepared Standalone entry", async () => {
    const result = await compile(
      `
        function positiveOrZero(n: number): number {
          let x = n;
          if (n < 0) x = 0;
          return x;
        }
        export function run(n: number): number { return positiveOrZero(n); }
      `,
      {
        fileName: "structured-inline.ts",
        target: "standalone",
        wholeProgram: { kind: "prepared-program-required", version: 1 },
        emitWat: true,
      },
    );
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    const runBody = extractFuncBody(result.wat, "run");
    expect(runBody).toContain("(if");
    expect(runBody).not.toContain("call ");
    const module = await WebAssembly.compile(result.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const instance = await WebAssembly.instantiate(module, {});
    const run = instance.exports.run as (n: number) => number;
    expect(run(-4)).toBe(0);
    expect(run(7)).toBe(7);
  });

  it("inlines Prepared early returns and runs only the selected Wasm arm", async () => {
    const result = await compile(
      `
        var trace: number = 0;
        function early(n: number): number {
          if (n < 0) { trace = n; return 13; }
          trace = n + 1;
          return 17;
        }
        export function run(n: number): number { return early(n) + trace; }
      `,
      {
        fileName: "early-return-inline.ts",
        target: "standalone",
        wholeProgram: { kind: "prepared-program-required", version: 1 },
        emitWat: true,
      },
    );
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    const runBody = extractFuncBody(result.wat, "run");
    expect(runBody).toContain("(if");
    expect(runBody).not.toContain("call ");
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    (instance.exports.__module_init as (() => void) | undefined)?.();
    const run = instance.exports.run as (n: number) => number;
    expect(run(-3)).toBe(10);
    expect(run(5)).toBe(23);
  });

  it("keeps a structured recursive call through the Prepared Standalone entry", async () => {
    const result = await compile(
      `
        function rec(n: number): number { return n < 1 ? 3 : rec(n - 1); }
        export function run(n: number): number { return rec(n); }
      `,
      {
        fileName: "structured-inline-recursion.ts",
        target: "standalone",
        wholeProgram: { kind: "prepared-program-required", version: 1 },
        emitWat: true,
      },
    );
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    const runBody = extractFuncBody(result.wat, "run");
    expect(runBody).toMatch(/\b(?:return_)?call \d+/);
    expect(runBody).not.toContain("(if");
    const module = await WebAssembly.compile(result.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const instance = await WebAssembly.instantiate(module, {});
    const run = instance.exports.run as (n: number) => number;
    expect(run(0)).toBe(3);
    expect(run(5)).toBe(3);
  });

  it("does NOT inline a recursive callee: run body still contains a call", async () => {
    // `rec` is trivially self-recursive, single-block, small — the only
    // reason inlineSmall should skip it is the recursion guard. (We don't
    // execute the compiled wasm: IR `select` evaluates BOTH arms, so a
    // recursive ternary never terminates at runtime — the point of this
    // test is purely to assert the WAT still contains the call.)
    const source = `
      function rec(n: number): number { return n < 0 ? n : rec(n - 1); }
      export function run(n: number): number { return rec(n); }
    `;
    const result = await compile(source, { experimentalIR: true, nativeStrings: true, emitWat: true });
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    // run's body should still call rec (not inlined, because rec is recursive).
    const runBody = extractFuncBody(result.wat, "run");
    expect(runBody).not.toBe("");
    expect(runBody).toContain("call ");
    // rec itself must still exist as a Wasm function (not eliminated).
    expect(result.wat).toContain("(func $rec");
    // The recursive self-call inside rec's body must remain.
    const recBody = extractFuncBody(result.wat, "rec");
    expect(recBody).toContain("call ");
  });

  it("does NOT inline a multi-block callee: run body still contains a call", async () => {
    // `sgn` has an early-return `if`, which from-ast lowers to >1 block.
    // It's non-recursive and small, so the ONLY reason inlineSmall skips it
    // is the multi-block guard.
    const source = `
      function sgn(n: number): number {
        if (n > 0) return 1;
        return n < 0 ? -1 : 0;
      }
      export function run(n: number): number { return sgn(n); }
    `;
    const result = await compile(source, { experimentalIR: true, nativeStrings: true, emitWat: true });
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    const runBody = extractFuncBody(result.wat, "run");
    expect(runBody).not.toBe("");
    expect(runBody).toContain("call ");
    expect(result.wat).toContain("(func $sgn");

    const { instance } = await WebAssembly.instantiate(result.binary, {
      env: {
        console_log_number: () => {},
        console_log_string: () => {},
        console_log_bool: () => {},
      },
    });
    const run = (instance.exports as Record<string, (n: number) => number>).run;
    expect(run(5)).toBe(1);
    expect(run(-5)).toBe(-1);
    expect(run(0)).toBe(0);
  });

  it("preserves a function with no inlinable calls (no op on the hot path)", async () => {
    const source = `
      export function f(n: number): number { return n * 2 + 1; }
    `;
    const result = await compile(source, { experimentalIR: true, nativeStrings: true, emitWat: true });
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);

    const { instance } = await WebAssembly.instantiate(result.binary, {
      env: {
        console_log_number: () => {},
        console_log_string: () => {},
        console_log_bool: () => {},
      },
    });
    const f = (instance.exports as Record<string, (n: number) => number>).f;
    expect(f(3)).toBe(7);
    expect(f(-2)).toBe(-3);
  });
});
