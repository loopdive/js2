// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BUILTIN_REACHABLE_KEYS, isArrayIndexKey } from "./builtin-prototype-keys.js";
import { constantKeyOf, type MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, carried, statementIf } from "./dynamic-value-types.js";

type Read = Extract<IrInstr, { kind: "dyn.member_get" }>;
type Write = Extract<IrInstr, { kind: "dyn.member_set" }>;

interface Group {
  readonly read: Read;
  readonly write: Write;
  readonly second?: Write;
  readonly literals: readonly IrInstr[];
  readonly length: number;
}

const eligibleKey = (name: string | undefined): name is string =>
  name !== undefined &&
  !isArrayIndexKey(name) &&
  !BUILTIN_REACHABLE_KEYS.object.has(name) &&
  name !== "length" &&
  name !== "arguments" &&
  name !== "caller";

type Copy = { readonly read: Read; readonly write: Write };
type LiteralCopy = Copy & { readonly literals: readonly IrInstr[] };
const copiesPerBatch = 4;
const instrsPerLiteralCopy = 6;

function copyOf(read: Read, write: IrInstr | undefined, readKey: string, b: MemberAccessBuilders): Copy | undefined {
  if (write?.kind !== "dyn.member_set" || write.recv !== read.recv || write.value !== read.result) return;
  const name = constantKeyOf(b.definitions, write.key);
  if (eligibleKey(name) && name !== readKey) return { read, write };
}

function literalCopyAt(buffer: readonly IrInstr[], index: number, b: MemberAccessBuilders): LiteralCopy | undefined {
  const [target, targetBox, source, sourceBox, read, write] = buffer.slice(index, index + instrsPerLiteralCopy);
  if (
    target?.kind !== "string.const" ||
    targetBox?.kind !== "box" ||
    targetBox.value !== target.result ||
    source?.kind !== "string.const" ||
    sourceBox?.kind !== "box" ||
    sourceBox.value !== source.result ||
    read?.kind !== "dyn.member_get" ||
    read.key !== sourceBox.result ||
    read.result == null ||
    write?.kind !== "dyn.member_set" ||
    write.key !== targetBox.result ||
    write.result != null ||
    !eligibleKey(source.value)
  )
    return;
  const copy = copyOf(read, write, source.value, b);
  return copy && { ...copy, literals: [target, targetBox, source, sourceBox] };
}

function selectCopyBatch(
  buffer: readonly IrInstr[],
  index: number,
  b: MemberAccessBuilders,
  useCounts: ReadonlyMap<IrValueId, number>,
): readonly LiteralCopy[] | undefined {
  if (buffer.length - index < copiesPerBatch * instrsPerLiteralCopy || buffer[index]?.kind !== "string.const") return;
  const first = literalCopyAt(buffer, index, b);
  if (!first || !b.kindsOf(first.read.recv).includes("object")) return;
  const copies = [first];
  for (let copyIndex = 1; copyIndex < copiesPerBatch; copyIndex++) {
    const next = literalCopyAt(buffer, index + copyIndex * instrsPerLiteralCopy, b);
    if (!next || next.read.recv !== first.read.recv) return;
    copies.push(next);
  }
  // A read retired into a batch cannot have a consumer outside its original store.
  return copies.every(({ read }) => useCounts.get(read.result!) === 1) ? copies : undefined;
}

function selectGroup(buffer: readonly IrInstr[], index: number, b: MemberAccessBuilders): Group | undefined {
  const read = buffer[index];
  if (read?.kind !== "dyn.member_get" || read.result == null || !b.kindsOf(read.recv).includes("object")) return;
  const keyName = (key: IrValueId) => constantKeyOf(b.definitions, key);
  const readKey = keyName(read.key);
  if (!eligibleKey(readKey)) return;
  const copy = copyOf(read, buffer[index + 1], readKey, b);
  if (copy) return { ...copy, literals: [], length: 2 };
  const [first, firstBox, write, next, nextBox, second] = buffer.slice(index + 1, index + 7);
  if (
    first?.kind !== "string.const" ||
    firstBox?.kind !== "box" ||
    firstBox.value !== first.result ||
    write?.kind !== "dyn.member_set" ||
    write.recv !== read.recv ||
    write.key !== firstBox.result ||
    next?.kind !== "string.const" ||
    nextBox?.kind !== "box" ||
    nextBox.value !== next.result ||
    second?.kind !== "dyn.member_set" ||
    second.recv !== read.recv ||
    second.key !== nextBox.result ||
    first.value !== readKey ||
    next.value === readKey ||
    !eligibleKey(next.value)
  )
    return;
  const produced = [read.result, first.result, firstBox.result, next.result, nextBox.result];
  if (produced.includes(write.value) || produced.includes(second.value)) return;
  return { read, write, second, literals: [first, firstBox, next, nextBox], length: 7 };
}

function probeData(
  read: Pick<Read, "recv" | "key">,
  write: Write,
  second: Write | undefined,
  previous: IrValueId,
  missed: IrValueId,
): IrInstr[] {
  return [
    second
      ? realmCall(
          "js.object.try-replace-data-pair",
          [read.recv, read.key, second.key, write.value, second.value],
          previous,
        )
      : realmCall("js.object.try-copy-own-data", [read.recv, read.key, write.key], previous),
    { kind: "unary", op: "ref.is_null", rand: previous, result: missed, resultType: BOOLEAN },
  ];
}

function lowerGroup(
  { read, write, second, literals }: Omit<Group, "length">,
  b: MemberAccessBuilders,
  lower: (instr: IrInstr) => IrInstr[],
): IrInstr[] {
  const previous = b.fresh();
  const missed = b.fresh();
  return [
    ...literals.flatMap(lower),
    ...probeData(read, write, second, previous, missed),
    b.branch(
      missed,
      (result) => {
        const value = b.fresh();
        return [
          ...lower({ ...read, result: value }),
          ...lower(second ? write : { ...write, value }),
          ...(second ? lower(second) : []),
          carried(value, result),
        ];
      },
      (result) => [carried(previous, result)],
      read.result!,
      CARRIER,
    ),
  ];
}

function lowerCopyBatch(
  copies: readonly LiteralCopy[],
  b: MemberAccessBuilders,
  lower: (instr: IrInstr) => IrInstr[],
): IrInstr[] {
  const copied = b.fresh();
  const missed = b.fresh();
  const args = [copies[0]!.read.recv, ...copies.flatMap(({ read, write }) => [read.key, write.key])];
  // Only key literals move ahead of the checked operations.
  return [
    ...copies.flatMap(({ literals }) => literals.flatMap(lower)),
    realmCall("js.object.try-copy-four-own-data", args, copied),
    { kind: "unary", op: "i32.eqz", rand: copied, result: missed, resultType: BOOLEAN },
    statementIf(
      missed,
      copies.flatMap(({ read, write }) => lowerGroup({ read, write, literals: [] }, b, lower)),
    ),
  ];
}

// Two simple assignments from live parameters can share the same writable-data
// proof as read/replace. Only the second key literal moves. A null result means
// neither store ran, so execute both original operations in source order.
function parameterStores(
  buffer: readonly IrInstr[],
  index: number,
  b: MemberAccessBuilders,
  lower: (instr: IrInstr) => IrInstr[],
  parameters: ReadonlySet<IrValueId>,
): IrInstr[] | undefined {
  const first = buffer[index];
  if (
    first?.kind !== "dyn.member_set" ||
    first.result != null ||
    !parameters.has(first.recv) ||
    !parameters.has(first.value)
  )
    return;
  const key = buffer[index + 1],
    box = buffer[index + 2],
    second = buffer[index + 3];
  if (
    key?.kind !== "string.const" ||
    box?.kind !== "box" ||
    box.value !== key.result ||
    second?.kind !== "dyn.member_set" ||
    second.result != null ||
    second.recv !== first.recv ||
    second.key !== box.result ||
    !parameters.has(second.value)
  )
    return;
  const name = constantKeyOf(b.definitions, first.key);
  if (!eligibleKey(name) || !eligibleKey(key.value) || name === key.value || !b.kindsOf(first.recv).includes("object"))
    return;
  const previous = b.fresh(),
    missed = b.fresh();
  return [
    ...lower(key),
    ...lower(box),
    ...probeData(first, first, second, previous, missed),
    statementIf(missed, [...lower(first), ...lower(second)]),
  ];
}

type LoopIndex = (key: IrValueId) => IrValueId | undefined;

/** For array[i].field each Get has its own continuation. Keep the evaluated
 * element if the second Get misses, even when the first one ran a getter. */
function guardedRead(
  read: Read,
  b: MemberAccessBuilders,
  lower: (instr: IrInstr) => IrInstr[],
  index?: { raw: IrValueId; box: IrInstr },
): IrInstr[] {
  const value = b.fresh();
  const missed = b.fresh();
  return [
    index
      ? realmCall("js.object.try-array-index-read", [read.recv, index.raw], value)
      : realmCall("js.object.try-element-field-read", [read.recv, read.key], value),
    { kind: "unary", op: "ref.is_null", rand: value, result: missed, resultType: BOOLEAN },
    b.branch(
      missed,
      (result) => [...(index ? lower(index.box) : []), ...lower({ ...read, result })],
      (result) => [carried(value, result)],
      read.result!,
      CARRIER,
    ),
  ];
}

/** Keep the original effects and order on a miss. */
export function lowerOwnDataGroups(
  buffer: readonly IrInstr[],
  b: MemberAccessBuilders,
  lower: (instr: IrInstr) => IrInstr[],
  useCounts: ReadonlyMap<IrValueId, number>,
  parameters: ReadonlySet<IrValueId>,
  loopIndex?: LoopIndex,
): IrInstr[] {
  const output: IrInstr[] = [];
  for (let index = 0; index < buffer.length; index++) {
    const instr = buffer[index]!;
    if (loopIndex && instr.kind === "box" && instr.result != null && useCounts.get(instr.result) === 1) {
      const read = buffer[index + 1];
      if (read?.kind === "dyn.member_get" && read.key === instr.result && read.result != null) {
        const raw = loopIndex(read.key);
        if (raw !== undefined && b.kindsOf(read.recv).includes("object")) {
          output.push(...guardedRead(read, b, lower, { raw, box: instr }));
          index++;
          continue;
        }
      }
    }
    if (loopIndex && instr.kind === "dyn.member_get" && instr.result != null) {
      const source = b.definitions.get(instr.recv);
      if (
        source?.kind === "dyn.member_get" &&
        loopIndex(source.key) !== undefined &&
        eligibleKey(constantKeyOf(b.definitions, instr.key)) &&
        b.kindsOf(instr.recv).includes("object")
      ) {
        output.push(...guardedRead(instr, b, lower));
        continue;
      }
    }
    const stores = parameterStores(buffer, index, b, lower, parameters);
    if (stores) {
      output.push(...stores);
      index += 3;
      continue;
    }
    const batch = selectCopyBatch(buffer, index, b, useCounts);
    if (batch) {
      output.push(...lowerCopyBatch(batch, b, lower));
      index += batch.length * instrsPerLiteralCopy - 1;
      continue;
    }
    const group = selectGroup(buffer, index, b);
    if (!group) {
      output.push(...lower(buffer[index]!));
      continue;
    }
    output.push(...lowerGroup(group, b, lower));
    index += group.length - 1;
  }
  return output;
}
