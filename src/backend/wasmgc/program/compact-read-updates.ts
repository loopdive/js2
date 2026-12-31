// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { globalGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import type { readGroup } from "./compact-read-plan.js";
import { lastInline, storeValue, type RecordLayout } from "./compact-record-storage.js";

type Group = NonNullable<ReturnType<typeof readGroup>>;
type Match = ReturnType<typeof directCallMatcher>;

// The old code moves inside the read group's fallback block. Never move a
// branch or exception edge that could refer to a label outside this write.
function movable(write: NeutralInstr) {
  let safe = true;
  walkInstructionDag<NeutralInstr>([write], (op) => {
    if ("depth" in op || op.op === "br_table" || op.op === "try_table") safe = false;
  });
  return safe;
}

/** Carry the group's own-data proof through strict assignments to the very
 * fields just read. A live compact key is writable. Even on the hit, keep
 * every local assignment (including the success result of the strict Set).
 * Never test or restart after the first write. */
export function compactReadUpdates(
  ops: NeutralInstr[],
  group: Group,
  receiver: number,
  owner: number,
  d: RecordLayout,
  match: Match,
  isUndefined: (op?: NeutralInstr) => boolean,
): { end: number; hit: NeutralInstr[] } | undefined {
  const slots = d.records;
  const guard = slots?.construction?.isOrdinary;
  if (
    !slots ||
    guard === undefined ||
    group.fields.some(({ save }) => save.op !== "local.set" || save.index === receiver)
  )
    return;

  // Only straight-line copies made after the last read can prove a key or
  // a receiver here. Destroy both facts on any new definition of the local.
  const aliases = new Set([receiver]);
  const keys = new Map<number, number>();
  const hit: NeutralInstr[] = [];
  let end = group.end;
  for (let count = 0; count < group.fields.length; count++) {
    let i = end;
    while (ops[i]?.op === "local.get" || ops[i]?.op === "global.get") {
      const input = ops[i]!,
        save = ops[i + 1];
      if (save?.op !== "local.set") break;
      if (input.op === "local.get" && aliases.has(input.index)) aliases.add(save.index);
      else aliases.delete(save.index);
      if (input.op === "global.get") keys.set(save.index, input.index);
      else keys.delete(save.index);
      i += 2;
    }
    const base = ops[i],
      branch = ops[i + 2];
    if (
      base?.op !== "local.get" ||
      !aliases.has(base.index) ||
      !match(ops[i + 1], guard) ||
      branch?.op !== "if" ||
      branch.blockType.kind !== "val" ||
      branch.then.length !== 8 ||
      ops[i + 3]?.op !== "drop"
    )
      break;
    const [target, key, value, self, setter, result, saved, read] = branch.then;
    if (
      target?.op !== "local.get" ||
      !aliases.has(target.index) ||
      self?.op !== "local.get" ||
      !aliases.has(self.index) ||
      key?.op !== "local.get" ||
      value?.op !== "local.get" ||
      !match(setter, slots.set) ||
      result?.op !== "if" ||
      result.blockType.kind !== "val" ||
      result.then.length !== 1 ||
      !isUndefined(result.then[0]) ||
      saved?.op !== "local.set" ||
      read?.op !== "local.get" ||
      saved.index !== read.index ||
      !movable(branch)
    )
      break;
    const literal = keys.get(key.index);
    const field = group.fields.find((f) => f.key.index === literal);
    if (!field || field.position >= lastInline) break;
    hit.push(
      ...ops.slice(end, i),
      ...storeValue(d, owner, field.position, value.index, "replace"),
      globalGet(slots.undefinedGlobal),
      saved,
    );
    aliases.delete(saved.index);
    keys.delete(saved.index);
    end = i + 4;
  }
  return end === group.end ? undefined : { end, hit };
}
