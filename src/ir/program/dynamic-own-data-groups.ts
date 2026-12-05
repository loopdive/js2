// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BUILTIN_REACHABLE_KEYS, isArrayIndexKey } from "./builtin-prototype-keys.js";
import { constantKeyOf, type MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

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

function selectGroup(buffer: readonly IrInstr[], index: number, b: MemberAccessBuilders): Group | undefined {
  const read = buffer[index];
  if (read?.kind !== "dyn.member_get" || read.result == null || !b.kindsOf(read.recv).includes("object")) return;
  const keyName = (key: IrValueId) => constantKeyOf(b.definitions, key);
  const readKey = keyName(read.key);
  if (!eligibleKey(readKey)) return;
  const copy = buffer[index + 1];
  if (copy?.kind === "dyn.member_set" && copy.recv === read.recv && copy.value === read.result) {
    const name = keyName(copy.key);
    if (eligibleKey(name) && name !== readKey) return { read, write: copy, literals: [], length: 2 };
  }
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

/** Keep the original evaluation on a miss. Only literal loads may move ahead of the checked read. */
export function lowerOwnDataGroups(
  buffer: readonly IrInstr[],
  b: MemberAccessBuilders,
  lower: (instr: IrInstr) => IrInstr[],
): IrInstr[] {
  const output: IrInstr[] = [];
  for (let index = 0; index < buffer.length; index++) {
    const group = selectGroup(buffer, index, b);
    if (!group) {
      output.push(...lower(buffer[index]!));
      continue;
    }
    const { read, write, second, literals } = group;
    const previous = b.fresh();
    const missed = b.fresh();
    output.push(
      ...literals.flatMap(lower),
      second
        ? realmCall(
            "js.object.try-replace-data-pair",
            [read.recv, read.key, second.key, write.value, second.value],
            previous,
          )
        : realmCall("js.object.try-copy-own-data", [read.recv, read.key, write.key], previous),
      { kind: "unary", op: "ref.is_null", rand: previous, result: missed, resultType: BOOLEAN },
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
    );
    index += group.length - 1;
  }
  return output;
}
