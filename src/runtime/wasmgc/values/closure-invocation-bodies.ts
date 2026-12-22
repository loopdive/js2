// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { CLOSURE_ARITY_FIELD_IDX } from "./closure-layouts.js";
import type { ClosureInvocationArityEntry, ClosureInvocationLayout } from "./closure-invocation-types.js";

/**
 * (#7354 Fa) Is the externref in `valueLocal` a function value: the dispatcher's root arm (below) as a predicate.
 * Sound only where every closure carrier descends from the root, as the native invocation layout requires.
 */
export function buildClosureRootTest(valueLocal: number, rootTypeIdx: number): NeutralInstr[] {
  return [{ op: "local.get", index: valueLocal }, { op: "value.to_object" }, { op: "object.is", type: rootTypeIdx }];
}

export function buildClosureFuncrefExtraction(
  layout: ClosureInvocationLayout,
  entries: readonly { readonly selfTypeIdx: number }[],
  anyLocal: number,
  funcLocal: number,
): NeutralInstr[] {
  // (#3673) Root-collapse: every shared-signature wrapper AND every
  // capture-carrying closure struct subtypes the canonical root wrapper
  // (mintClosureStructTypes / getOrCreateFuncRefWrapperTypes), and field 0 is
  // funcref on the root itself — so ONE `ref.test <root>` arm extracts the
  // funcref for all of them. Only shapes with no path to the root (named
  // function expressions, wrapper-less fallbacks) keep per-shape arms. The
  // old one-arm-per-shape ladder ran per dynamic call/arity-probe and scaled
  // with the number of closures in the program (hundreds for acorn).
  const rootIdx = layout.rootTypeIdx;
  const isRootDescendant = (typeIdx: number): boolean => {
    if (rootIdx === undefined) return false;
    let cur: number | undefined = typeIdx;
    let guard = 0;
    while (cur !== undefined && cur >= 0 && guard++ < 64) {
      if (cur === rootIdx) return true;
      const t: { kind: string; superTypeIdx?: number } | undefined = layout.types[cur];
      cur = t && t.kind === "struct" ? t.superTypeIdx : undefined;
    }
    return false;
  };
  const out: NeutralInstr[] = [];
  const seenShape = new Set<number>();
  let needRootArm = false;
  const ladderShapes: number[] = [];
  for (const entry of entries) {
    if (seenShape.has(entry.selfTypeIdx)) continue;
    seenShape.add(entry.selfTypeIdx);
    if (isRootDescendant(entry.selfTypeIdx)) needRootArm = true;
    else ladderShapes.push(entry.selfTypeIdx);
  }
  if (needRootArm) {
    out.push({ op: "local.get", index: anyLocal });
    out.push({ op: "object.is", type: rootIdx! });
    out.push({
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: anyLocal },
        { op: "object.as", type: rootIdx! },
        { op: "record.get", type: rootIdx!, field: 0 },
        { op: "local.set", index: funcLocal },
      ],
    });
  }
  for (const selfTypeIdx of ladderShapes) {
    out.push({ op: "local.get", index: anyLocal });
    out.push({ op: "object.is", type: selfTypeIdx });
    out.push({
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: anyLocal },
        { op: "object.as", type: selfTypeIdx },
        { op: "record.get", type: selfTypeIdx, field: 0 },
        { op: "local.set", index: funcLocal },
      ],
    });
  }
  return out;
}

export function buildClosureArityProbe(
  layout: ClosureInvocationLayout,
  entries: readonly ClosureInvocationArityEntry[],
  valueLocal: number,
  anyLocal: number,
  funcLocal: number,
): NeutralInstr[] | undefined {
  if (entries.length === 0) return undefined;
  // (#3673) Root fast path: every closure struct in the wrapper hierarchy
  // carries its declared arity as field CLOSURE_ARITY_FIELD_IDX, so ONE
  // `ref.test <root>` + `struct.get` answers the probe — the per-func-type
  // `ref.test` chain (90 arms on compiled acorn) survives only for closure
  // shapes OUTSIDE the hierarchy (e.g. fnctor ctor closures).
  const rootIdx = layout.rootTypeIdx;
  const isRootDescendant = (typeIdx: number): boolean => {
    if (rootIdx === undefined) return false;
    let cur: number | undefined = typeIdx;
    let guard = 0;
    while (cur !== undefined && cur >= 0 && guard++ < 64) {
      if (cur === rootIdx) return true;
      const t: { kind: string; superTypeIdx?: number } | undefined = layout.types[cur];
      cur = t && t.kind === "struct" ? t.superTypeIdx : undefined;
    }
    return false;
  };
  const ladderEntries = entries.filter((e) => !isRootDescendant(e.selfTypeIdx));
  // Nested if/else so exactly ONE arm wins (the export twin uses early `return`,
  // which is unavailable mid-body).
  let chain: NeutralInstr[] = [{ op: "i32.const", value: -1 }];
  for (let i = ladderEntries.length - 1; i >= 0; i--) {
    chain = [
      { op: "local.get", index: funcLocal },
      { op: "object.is", type: ladderEntries[i]!.funcTypeIdx },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [{ op: "i32.const", value: ladderEntries[i]!.closureArity }],
        else: chain,
      },
    ];
  }
  const slowPath: NeutralInstr[] = [
    { op: "function.null" },
    { op: "local.set", index: funcLocal },
    ...buildClosureFuncrefExtraction(layout, ladderEntries, anyLocal, funcLocal),
    ...chain,
  ];
  if (rootIdx === undefined) {
    return [
      { op: "local.get", index: valueLocal },
      { op: "value.to_object" },
      { op: "local.set", index: anyLocal },
      ...slowPath,
    ];
  }
  return [
    { op: "local.get", index: valueLocal },
    { op: "value.to_object" },
    { op: "local.tee", index: anyLocal },
    { op: "object.is", type: rootIdx },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "local.get", index: anyLocal },
        { op: "object.as", type: rootIdx },
        { op: "record.get", type: rootIdx, field: CLOSURE_ARITY_FIELD_IDX },
      ],
      else: slowPath,
    },
  ];
}

/** The actual legacy export body, shared by ledger-owned native invocation. */
export function buildClosureArityBody(
  layout: ClosureInvocationLayout,
  entries: readonly ClosureInvocationArityEntry[],
): NeutralInstr[] {
  // Locals: 0 = value externref (param), 1 = anyref, 2 = funcref.
  const anyLocal = 1;
  const funcLocal = 2;
  // (#3673) Root fast path — mirror of buildClosureArityProbe: one
  // struct.get on the wrapper root answers every in-hierarchy closure; the
  // per-func-type chain survives only for shapes outside the hierarchy.
  const rootIdxForExport = layout.rootTypeIdx;
  const isRootDescendantExport = (typeIdx: number): boolean => {
    if (rootIdxForExport === undefined) return false;
    let cur: number | undefined = typeIdx;
    let guard = 0;
    while (cur !== undefined && cur >= 0 && guard++ < 64) {
      if (cur === rootIdxForExport) return true;
      const t: { kind: string; superTypeIdx?: number } | undefined = layout.types[cur];
      cur = t && t.kind === "struct" ? t.superTypeIdx : undefined;
    }
    return false;
  };
  const ladderEntriesExport = entries.filter((e) => !isRootDescendantExport(e.selfTypeIdx));
  const body: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "local.set", index: anyLocal },
  ];
  if (rootIdxForExport !== undefined) {
    body.push(
      { op: "local.get", index: anyLocal },
      { op: "object.is", type: rootIdxForExport },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: anyLocal },
          { op: "object.as", type: rootIdxForExport },
          { op: "record.get", type: rootIdxForExport, field: CLOSURE_ARITY_FIELD_IDX },
          { op: "return" },
        ],
      },
    );
  }
  body.push(...buildClosureFuncrefExtraction(layout, ladderEntriesExport, anyLocal, funcLocal));
  for (const entry of ladderEntriesExport) {
    body.push({ op: "local.get", index: funcLocal });
    body.push({ op: "object.is", type: entry.funcTypeIdx });
    body.push({
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "i32.const", value: entry.closureArity }, { op: "return" }],
    });
  }
  body.push({ op: "i32.const", value: -1 });

  return body;
}

export interface ClosureArgumentState {
  readonly argc: number;
  readonly extrasArgv: number;
  readonly extrasVecTypeIdx: number;
  readonly extrasArrTypeIdx: number;
}

/** The legacy method dispatcher's actual argc/extras setup. */
export function buildClosureMethodArgumentState(
  arity: number,
  closureArity: number,
  state: ClosureArgumentState,
): NeutralInstr[] {
  const setupInstrs: NeutralInstr[] = [
    { op: "global.get", index: state.argc },
    { op: "i32.const", value: 0 },
    { op: "i32.ge_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "global.get", index: state.argc },
        { op: "i32.const", value: closureArity },
        { op: "i32.lt_s" },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [{ op: "global.get", index: state.argc }],
          else: [{ op: "i32.const", value: closureArity }],
        },
      ],
      else: [{ op: "i32.const", value: closureArity }],
    },
    { op: "global.set", index: state.argc },
  ];
  return [...setupInstrs, ...publishExtras(state, closureArity + 2, Math.max(0, arity - closureArity))];
}

/** A new array of the `count` (> 0) parameters from `firstLocal`. */
function fixedArray(state: ClosureArgumentState, firstLocal: number, count: number): NeutralInstr[] {
  return [
    ...Array.from({ length: count }, (_, index): PlainInstr => ({ op: "local.get", index: firstLocal + index })),
    { op: "sequence.new_fixed", type: state.extrasArrTypeIdx, length: count },
  ];
}

function publishExtras(state: ClosureArgumentState, firstLocal: number, count: number): NeutralInstr[] {
  const vector: NeutralInstr[] = count
    ? [
        { op: "i32.const", value: count },
        ...fixedArray(state, firstLocal, count),
        { op: "record.new", type: state.extrasVecTypeIdx },
      ]
    : [{ op: "object.null", type: state.extrasVecTypeIdx }];
  return [...vector, { op: "global.set", index: state.extrasArgv }];
}

/**
 * (#7927) `js.closure.vector:N(length, …N operands)`: the first `length` operands (all N where it is larger) as a new
 * argument vector. Locals: the length as an i32, then the new array.
 */
export function buildVectorDefinition(
  state: ClosureArgumentState,
  count: number,
): { readonly locals: LocalDef[]; readonly body: NeutralInstr[] } {
  const [length, out] = [count + 1, count + 2];
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  return {
    locals: [
      { name: "length", type: { kind: "i32" } },
      { name: "out", type: { kind: "ref_null", typeIdx: state.extrasArrTypeIdx } },
    ],
    body: [
      get(0),
      { op: "i32.trunc_sat_f64_u" },
      { op: "local.tee", index: length },
      { op: "i32.const", value: count },
      get(length),
      { op: "i32.const", value: count },
      { op: "i32.lt_u" },
      { op: "select" },
      { op: "local.tee", index: length },
      { op: "sequence.new_default", type: state.extrasArrTypeIdx },
      { op: "local.tee", index: out },
      { op: "i32.const", value: 0 },
      ...fixedArray(state, 1, count),
      { op: "i32.const", value: 0 },
      get(length),
      { op: "sequence.copy", to: state.extrasArrTypeIdx, from: state.extrasArrTypeIdx },
      get(length),
      get(out),
      { op: "object.non_null" },
      { op: "record.new", type: state.extrasVecTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

export function buildPublishExtraArgumentsBody(state: ClosureArgumentState, count: number): NeutralInstr[] {
  return [{ op: "local.get", index: 0 }, { op: "global.set", index: state.argc }, ...publishExtras(state, 1, count)];
}

/** Read one entry-time position before the length helper consumes the packet. */
export function buildExtraArgumentBody(state: ClosureArgumentState, undefinedValue: FuncHandle): NeutralInstr[] {
  const vector = (): NeutralInstr[] => [{ op: "global.get", index: state.extrasArgv }, { op: "object.non_null" }];
  const missing = (): NeutralInstr[] => [{ op: "call", funcIdx: undefinedValue }, { op: "return" }];
  return [
    { op: "global.get", index: state.extrasArgv },
    { op: "object.is_null" },
    { op: "if", blockType: { kind: "empty" }, then: missing() },
    { op: "local.get", index: 0 },
    ...vector(),
    { op: "record.get", type: state.extrasVecTypeIdx, field: 0 },
    { op: "i32.ge_u" },
    { op: "if", blockType: { kind: "empty" }, then: missing() },
    ...vector(),
    { op: "record.get", type: state.extrasVecTypeIdx, field: 1 },
    { op: "local.get", index: 0 },
    { op: "sequence.get", type: state.extrasArrTypeIdx },
  ];
}

/** (#7717) The entry-time extras whole (an argument vector, or null) before the length helper consumes the packet. */
export function buildExtrasVectorBody(state: Pick<ClosureArgumentState, "extrasArgv">): NeutralInstr[] {
  return [{ op: "global.get", index: state.extrasArgv }, { op: "value.from_object" }];
}

/**
 * (#7562) The callee half of that protocol, run at the entry of a function that reads `arguments`: take `__argc` and
 * the extras, clear both so a later callee cannot read them, and leave `argc + extras.length` (`arguments.length`) as
 * an f64. `-1` marks an entry no caller published a count for; `unknownCount` answers it with an i32.
 */
export function buildArgumentsCountBody(
  state: Omit<ClosureArgumentState, "extrasArrTypeIdx">,
  locals: { readonly argc: number; readonly extras: number },
  unknownCount: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    { op: "global.get", index: state.argc },
    { op: "local.tee", index: locals.argc },
    { op: "i32.const", value: -1 },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...unknownCount, { op: "local.set", index: locals.argc }],
      else: [],
    },
    { op: "i32.const", value: -1 },
    { op: "global.set", index: state.argc },
    { op: "global.get", index: state.extrasArgv },
    { op: "local.set", index: locals.extras },
    { op: "object.null", type: state.extrasVecTypeIdx },
    { op: "global.set", index: state.extrasArgv },
    { op: "local.get", index: locals.argc },
    { op: "local.get", index: locals.extras },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "i32.const", value: 0 }],
      else: [
        { op: "local.get", index: locals.extras },
        { op: "object.non_null" },
        { op: "record.get", type: state.extrasVecTypeIdx, field: 0 },
      ],
    },
    { op: "i32.add" },
    { op: "f64.convert_i32_s" },
  ];
}

/** (#7562) The caller half of a direct call: publish its count (the i32 parameter) and no extras. */
export function buildPublishArgcBody(state: Omit<ClosureArgumentState, "extrasArrTypeIdx">): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "global.set", index: state.argc },
    { op: "object.null", type: state.extrasVecTypeIdx },
    { op: "global.set", index: state.extrasArgv },
  ];
}

const asEq = (local: number): NeutralInstr[] => [
  { op: "local.get", index: local },
  { op: "value.to_object" },
  { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
];

/** (#7844) The new.target protocol's globals: the record of [[Construct]]'s callee, and the realm's `undefined`. */
export interface NewTargetState {
  readonly constructCallee: number;
  readonly constructTarget: number;
  readonly undefinedGlobal: number;
}

/** (#7844) [[Construct]]'s half of the new.target protocol: record the callee and its effective newTarget. */
export function buildPublishConstructBody(state: NewTargetState): NeutralInstr[] {
  return [
    ...asEq(1),
    { op: "global.set", index: state.constructTarget },
    ...asEq(0),
    { op: "global.set", index: state.constructCallee },
  ];
}

/**
 * (#7844) An observer's entry half: the saved newTarget where the callee matches parameter 0, else
 * `undefined`; the record is cleared either way, so no other entry and no later [[Call]] can read it. A record and a
 * function object compare by identity (`ref.eq`).
 */
export function buildTakeNewTargetBody(state: NewTargetState): NeutralInstr[] {
  return [
    { op: "global.get", index: state.constructCallee },
    ...asEq(0),
    { op: "object.same" },
    { op: "object.null", type: COMPARABLE_OBJECT },
    { op: "global.set", index: state.constructCallee },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [{ op: "global.get", index: state.constructTarget }, { op: "value.from_object" }],
      else: [{ op: "global.get", index: state.undefinedGlobal }, { op: "value.from_object" }],
    },
    { op: "object.null", type: COMPARABLE_OBJECT },
    { op: "global.set", index: state.constructTarget },
  ];
}

export function orderClosureDispatchEntries<T extends { funcTypeIdx: number; rest?: unknown }>(
  types: readonly TypeDef[],
  entries: T[],
): T[] {
  const breadth = (type: ValType | undefined): number =>
    type?.kind === "externref" || type?.kind === "anyref" ? 1 : 0;
  const score = (entry: T) => {
    const def = types[entry.funcTypeIdx];
    if (!def || def.kind !== "func") return { params: 0, results: 0 };
    // Skip the lifted self parameter. Host dispatch only converts user args.
    const params = def.params.slice(1).reduce((sum, type) => sum + breadth(type), 0);
    const results = def.results.reduce((sum, type) => sum + breadth(type), 0);
    return { params, results };
  };
  const ordered = entries
    .map((entry, index) => ({ entry, index, score: score(entry) }))
    .sort((a, b) => {
      // Shape-qualified rest entries must win over a same-signature ordinary
      // vec entry.  The stable index tie-break preserves deterministic output.
      const restOrder = Number(Boolean(b.entry.rest)) - Number(Boolean(a.entry.rest));
      if (restOrder !== 0) return restOrder;
      // Function-parameter contravariance: broad host-facing parameters first.
      if (a.score.params !== b.score.params) return b.score.params - a.score.params;
      // Function-result covariance: concrete results first, broad externref
      // results last, so a broad result arm cannot claim a narrower closure.
      if (a.score.results !== b.score.results) return a.score.results - b.score.results;
      return a.index - b.index;
    })
    .map(({ entry }) => entry);
  return ordered;
}

/** Shared executable call core; conversion and state inputs are explicit operand sequences. */
export function buildClosureMethodCallBody(
  entry: Pick<ClosureInvocationArityEntry, "selfTypeIdx" | "funcTypeIdx">,
  anyLocal: number,
  funcLocal: number,
  setupInstrs: readonly NeutralInstr[],
  argumentInstrs: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    ...structuredClone([...setupInstrs]),
    { op: "local.get", index: anyLocal },
    { op: "object.as", type: entry.selfTypeIdx },
    ...structuredClone([...argumentInstrs]),
    { op: "local.get", index: funcLocal },
    { op: "object.as", type: entry.funcTypeIdx },
    { op: "function.call", type: entry.funcTypeIdx },
  ];
}
