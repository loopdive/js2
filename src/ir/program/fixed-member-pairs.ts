// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10359) Reuse table[key][field] in one activation. A numeric position must
 * imply a constant key. Both Gets must find permanent own data properties. */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { readSlot, writeSlot, statementIf } from "../core/statements.js";
import { constantKey, constantKeyOf, dynamicMemberRead, type MemberAccessBuilders } from "./dynamic-member-access.js";
import { denseLiteralValues } from "./dynamic-array-constructors.js";
import { nullableProbe, readProbe } from "./dynamic-read-probes.js";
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
  const values = denseLiteralValues(b.definitions, literal);
  if (!values || values.length < 2 || values.some((v) => constantKeyOf(b.definitions, v) === undefined)) return;
  return { index, length: values.length };
}

/** readStringChoice emits exact comparisons with successive positions.
 * Only their true arms name known keys. The final else is never cached. */
function selection(b: MemberAccessBuilders, id: IrValueId): KeyChoice | undefined {
  let index: IrValueId | undefined;
  let length = 0;
  let node = b.definitions.get(id);
  while (node?.kind === "if") {
    const cond = b.definitions.get(node.cond);
    if (cond?.kind !== "binary" || cond.op !== "f64.eq") return;
    if (length === 4 || constantKeyOf(b.definitions, node.thenValue) === undefined) return;
    const rhs = b.definitions.get(cond.rhs);
    if (rhs?.kind !== "const" || rhs.value.kind !== "f64" || rhs.value.value !== length) return;
    index ??= cond.lhs;
    if (cond.lhs !== index) return;
    length++;
    node = b.definitions.get(node.elseValue);
  }
  if (index !== undefined && length > 1) return { index, length };
}

const fixedRead = "js.object.try-read-fixed-data";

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
  const [saved, same, none] = [b.fresh(), b.fresh(), b.fresh()];
  // The slots start null. No value can be carried across an owner change.
  const remember = (answer: IrValueId) => {
    const reset = entries.map((e) => writeSlot(e.value, none));
    return [
      statementIf(same, [], reset),
      writeSlot(owner, first.recv),
      ...entries.map((e) => statementIf(e.matches, [writeSlot(e.value, answer)])),
    ];
  };
  // Neither probe can call user code. A miss at either step restores both Gets.
  const probePair: Arm = (r) => {
    const row = readProbe(b, fixedRead, first.recv, first.key);
    const field: Arm = (out) => [...fixed.prelude, realmCall(fixedRead, [row.value, fixed.key], out)];
    const { check, value, miss } = nullableProbe(b, (v) => [
      b.branch(row.miss, (t) => [carried(row.value, t)], field, v, CARRIER),
    ]);
    return [
      ...row.check,
      ...check,
      writeSlot(disabled, miss),
      statementIf(miss, [], remember(value)),
      carried(value, r),
    ];
  };
  const absent: Arm = (r) => [carried(none, r)];
  const match =
    (i: number): Arm =>
    (r) => {
      const entry = entries[i];
      return entry
        ? [b.branch(entry.matches, (out) => [readSlot(entry.value, out, CARRIER)], match(i + 1), r, CARRIER)]
        : absent(r);
    };
  const lookup: Arm = (out) => {
    const cached = nullableProbe(b, (r) => [b.branch(same, match(0), absent, r, CARRIER)]);
    return [
      ...entries.flatMap((e, position) => {
        const n = b.fresh();
        return [numberConst(position, n), booleanOf("f64.eq", choice.index, n, e.matches)];
      }),
      readSlot(owner, saved, CARRIER),
      realmCall("js.object.same-value", [first.recv, saved], same),
      ...cached.check,
      cached.answer(probePair, out),
    ];
  };
  // An uncacheable path pays for at most one failed attempt per activation.
  const skip = b.fresh();
  const path = nullableProbe(b, (r) => [b.branch(skip, absent, lookup, r, CARRIER)]);
  const fallback: Arm = (r) => [
    ...atPlaceOf(first, dynamicMemberRead(b, first, first.result!)),
    ...dynamicMemberRead(b, last, r),
  ];
  return [nullConst(none), readSlot(disabled, skip, BOOLEAN), ...path.check, path.answer(fallback, last.result!)];
}

/** The first Get checks the descriptor. Only the reference to the field
 * value is permanent. Reading through that reference can still have effects. */
function repeatedReads(b: MemberAccessBuilders, run: readonly IrInstr[], groups: Map<string, Read[]>, lower: Lower) {
  const shared = new Map<IrInstr, () => readonly IrInstr[]>();
  for (const reads of groups.values()) {
    // Amortize the descriptor test over at least two further reads.
    if (reads.length < 3 || forcesMiss()) continue;
    const first = reads[0]!;
    const { check, answer } = readProbe(b, fixedRead, first.recv, first.key);
    for (const read of reads)
      shared.set(read, () => {
        const result = answer((r) => dynamicMemberRead(b, read, r), read.result!);
        return atPlaceOf(read, read === first ? [...check, result] : [result]);
      });
  }
  if (!shared.size) return lower(run);
  const parts: (readonly IrInstr[])[] = [];
  let start = 0;
  for (let i = 0; i < run.length; i++) {
    const expand = shared.get(run[i]!);
    if (!expand) continue;
    parts.push(lower(run.slice(start, i)), expand());
    start = i + 1;
  }
  parts.push(lower(run.slice(start)));
  return parts.flat();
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
    if (run.length < 3) return lower(run);
    const groups = new Map<string, Read[]>();
    for (let i = 0; i < run.length; i++) {
      const first = run[i]!;
      if (
        first.kind !== "dyn.member_get" ||
        first.result == null ||
        !loopReads.has(first.result) ||
        isCallee(first.result) ||
        !b.kindsOf(first.recv).includes("object")
      )
        continue;
      const name = constantKeyOf(b.definitions, first.key);
      if (name !== undefined) {
        const id = first.recv + ":" + name;
        const group = groups.get(id);
        if (group) group.push(first);
        else groups.set(id, [first]);
        continue;
      }
      if (uses.get(first.result) !== 1) continue;
      const choice = choices.get(first.key) ?? selection(b, first.key);
      if (!choice) continue;
      const literal = run[i + 1],
        box = run[i + 2],
        last = run[i + 3];
      if (
        (literal?.kind !== "string.const" && literal?.kind !== "const") ||
        box?.kind !== "box" ||
        box.value !== literal.result ||
        last?.kind !== "dyn.member_get" ||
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
    return repeatedReads(b, run, groups, lower);
  };
}
