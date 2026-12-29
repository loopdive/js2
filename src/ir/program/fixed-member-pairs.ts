// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10359) Reuse table[key][field] in one activation. A numeric position must
 * imply a constant key. Both Gets must find permanent own data properties. */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { readSlot, writeSlot, statementIf } from "../core/statements.js";
import { constantKey, constantKeyOf, dynamicMemberRead, type MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried, nullConst, booleanOf, numberConst } from "./dynamic-value-types.js";
import { atPlaceOf } from "./expansion-places.js";

type Read = Extract<IrInstr, { kind: "dyn.member_get" }>;
type FixedKey = NonNullable<ReturnType<typeof constantKey>>;
export type AllocateReadSlot = (name: string, type: { kind: "i32" } | { kind: "externref" }) => number;
type Lower = (run: readonly IrInstr[]) => IrInstr[];
export interface KeyChoice {
  readonly index: IrValueId;
  readonly length: number;
}

/** The dense, all-string subset of a deferred literal. A hole could read a
 * different key from the prototype every time. */
export function literalChoice(b: MemberAccessBuilders, literal: IrInstrCall, index: IrValueId): KeyChoice | undefined {
  const length = (literal.args.length - 1) / 2;
  if (length < 2) return;
  for (let i = 0; i < length; i++) {
    const position = b.definitions.get(literal.args[2 * i + 1]!);
    if (
      position?.kind !== "const" ||
      position.value.kind !== "f64" ||
      position.value.value !== i ||
      constantKeyOf(b.definitions, literal.args[2 * i + 2]!) === undefined
    )
      return;
  }
  return { index, length };
}

/** readStringChoice emits exact comparisons with successive positions.
 * Only their true arms name known keys. The final else is never cached. */
function selection(b: MemberAccessBuilders, id: IrValueId): KeyChoice | undefined {
  let index: IrValueId | undefined;
  let length = 0;
  let node = b.definitions.get(id);
  while (node?.kind === "if") {
    const cond = b.definitions.get(node.cond);
    if (
      cond?.kind !== "binary" ||
      cond.op !== "f64.eq" ||
      length === 4 ||
      constantKeyOf(b.definitions, node.thenValue) === undefined
    )
      return;
    const rhs = b.definitions.get(cond.rhs);
    if (rhs?.kind !== "const" || rhs.value.kind !== "f64" || rhs.value.value !== length) return;
    index ??= cond.lhs;
    if (cond.lhs !== index) return;
    length++;
    node = b.definitions.get(node.elseValue);
  }
  if (index !== undefined && length > 1) return { index, length };
}

const missing = (rand: IrValueId, result: IrValueId): IrInstr => ({
  kind: "unary",
  op: "ref.is_null",
  rand,
  result,
  resultType: BOOLEAN,
});

/** Probes cannot call user code. A null result at either step leaves
 * the complete ordinary pair in charge, including its exception order. */
function probePair(
  b: MemberAccessBuilders,
  first: Read,
  fixed: FixedKey,
  disabled: number,
  remember: (value: IrValueId) => IrInstr[],
): Arm {
  return (r) => {
    const row = b.fresh(),
      miss = b.fresh(),
      value = b.fresh(),
      failed = b.fresh();
    return [
      realmCall("js.object.try-read-fixed-data", [first.recv, first.key], row),
      missing(row, miss),
      b.branch(
        miss,
        (out) => [carried(row, out)],
        (out) => [...fixed.prelude, realmCall("js.object.try-read-fixed-data", [row, fixed.key], out)],
        value,
        CARRIER,
      ),
      missing(value, failed),
      writeSlot(disabled, failed),
      statementIf(failed, [], remember(value)),
      carried(value, r),
    ];
  };
}

function fixedPair(
  b: MemberAccessBuilders,
  first: Read,
  last: Read,
  fixed: FixedKey,
  slot: AllocateReadSlot,
  choice: KeyChoice,
) {
  const disabled = slot("mutable path", { kind: "i32" });
  const owner = slot("table", { kind: "externref" }),
    entries = Array.from({ length: choice.length }, () => ({
      value: slot("field", { kind: "externref" }),
      matches: b.fresh(),
    }));
  const saved = b.fresh(),
    same = b.fresh(),
    none = b.fresh();
  // The slots start null. No value can be carried across an owner change.
  const remember = (answer: IrValueId) => {
    const reset = entries.map((e) => writeSlot(e.value, none));
    return [
      statementIf(same, [], reset),
      writeSlot(owner, first.recv),
      ...entries.map((e) => statementIf(e.matches, [writeSlot(e.value, answer)])),
    ];
  };
  const match =
    (i: number): Arm =>
    (r) => {
      const entry = entries[i];
      return entry
        ? [b.branch(entry.matches, (out) => [readSlot(entry.value, out, CARRIER)], match(i + 1), r, CARRIER)]
        : [carried(none, r)];
    };
  const lookup: Arm = (out) => {
    const answer = b.fresh(),
      miss = b.fresh();
    return [
      ...entries.flatMap((e, position) => {
        const n = b.fresh();
        return [numberConst(position, n), booleanOf("f64.eq", choice.index, n, e.matches)];
      }),
      readSlot(owner, saved, CARRIER),
      realmCall("js.object.same-value", [first.recv, saved], same),
      b.branch(same, match(0), (r) => [carried(none, r)], answer, CARRIER),
      missing(answer, miss),
      b.branch(miss, probePair(b, first, fixed, disabled, remember), (r) => [carried(answer, r)], out, CARRIER),
    ];
  };
  // An uncacheable path pays for at most one failed attempt per activation.
  const skip = b.fresh(),
    value = b.fresh(),
    miss = b.fresh();
  return [
    nullConst(none),
    readSlot(disabled, skip, BOOLEAN),
    b.branch(skip, (r) => [carried(none, r)], lookup, value, CARRIER),
    missing(value, miss),
    b.branch(
      miss,
      (r) => [...atPlaceOf(first, dynamicMemberRead(b, first, first.result!)), ...dynamicMemberRead(b, last, r)],
      (r) => [carried(value, r)],
      last.result!,
      CARRIER,
    ),
  ];
}

/** Only a literal and its box can move before the first read. */
export function fixedMemberPairs(
  b: MemberAccessBuilders,
  choices: ReadonlyMap<IrValueId, KeyChoice>,
  loopReads: ReadonlySet<IrValueId>,
  uses: ReadonlyMap<IrValueId, number>,
  isCallee: (v: IrValueId) => boolean,
  slot: AllocateReadSlot,
  lower: Lower,
): Lower {
  return (run) => {
    for (let i = 0; i + 3 < run.length; i++) {
      const first = run[i]!;
      if (
        first.kind !== "dyn.member_get" ||
        first.result == null ||
        !loopReads.has(first.result) ||
        uses.get(first.result) !== 1 ||
        !b.kindsOf(first.recv).includes("object")
      )
        continue;
      const choice = choices.get(first.key) ?? selection(b, first.key);
      if (!choice) continue;
      const literal = run[i + 1]!,
        box = run[i + 2]!,
        last = run[i + 3]!;
      if (
        (literal.kind !== "string.const" && literal.kind !== "const") ||
        box.kind !== "box" ||
        box.value !== literal.result ||
        last.kind !== "dyn.member_get" ||
        last.recv !== first.result ||
        last.key !== box.result ||
        last.result == null ||
        isCallee(last.result)
      )
        continue;
      const fixed = constantKey(b, { instr: last, recv: last.recv, key: last.key, mode: { kind: "read" } });
      if (!fixed || forcesMiss()) continue;
      return [
        ...lower(run.slice(0, i)),
        ...lower([literal, box]),
        ...atPlaceOf(last, fixedPair(b, first, last, fixed, slot, choice)),
        ...lower(run.slice(i + 4)),
      ];
    }
    return lower(run);
  };
}
