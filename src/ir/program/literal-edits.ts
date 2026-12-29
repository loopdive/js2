// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10474) Fold a fresh literal's unobserved deletes and field additions into its definitions. */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import {
  IR_DYN_DELETE_SLOPPY_HELPER,
  IR_DYN_DELETE_STRICT_HELPER,
} from "../../shared/contracts/dynamic-delete-helper.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { calledIntrinsic, literalStringText } from "../core/node-questions.js";
import type { IrDefinitions as Definitions } from "../analysis/value-ranges.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { OBJECT_PROTOTYPE_KEYS } from "./builtin-prototype-keys.js";
import { constantKeyOf } from "./dynamic-member-access.js";
import { isRuntimeCall, realmCall } from "./dynamic-realm-calls.js";
import { booleanConst } from "./dynamic-value-types.js";

/** No instruction here can reveal the receiver, call user code or change its properties. */
function operand(i: IrInstr, owner: IrValueId, alias?: IrValueId) {
  switch (i.kind) {
    case "const":
    case "string.const":
      return true;
    case "coerce.to_externref":
    case "box":
      return i.value !== owner && i.value !== alias;
    case "intrinsic":
      return !i.provider && (i.id === "js.number.box" || i.id === "js.boolean.box");
    default:
      return false;
  }
}

/** Every field is configurable, writable and enumerable. Keep all definitions of a repeated name together. */
function field(i: IrInstr, owner: IrValueId, defs: Definitions) {
  if (
    i.kind !== "call" ||
    calledIntrinsic(i) !== "js.object.define-data" ||
    i.args[0] !== owner ||
    i.args[2] === owner ||
    i.result !== null
  )
    return;
  const word = defs.get(i.args[3]!);
  if (word?.kind !== "const" || word.value.kind !== "f64" || word.value.value !== FULL_DATA_DESCRIPTOR) return;
  const key = literalStringText(defs.get(i.args[1]!), defs);
  if (key !== undefined) return { key, word: i.args[3]! };
}

/** Stop at the first possible observation, including control flow. A later use sees the same final property order. */
export function literalEdits(buffer: readonly IrInstr[], start: number, owner: IrValueId, defs: Definitions) {
  const fields = new Map<string, number[]>();
  const edits = new Map<number, IrInstr | null>();
  let alias: IrValueId | undefined, word: IrValueId | undefined;
  let end = start;
  for (let at = start + 1; at < buffer.length; at++) {
    const i = buffer[at]!;
    if (operand(i, owner, alias)) continue;
    if (alias === undefined) {
      if (i.kind === "box" && i.value === owner && i.result !== null) {
        alias = i.result;
        continue;
      }
      const data = field(i, owner, defs);
      if (!data) break;
      word = data.word;
      const previous = fields.get(data.key);
      if (previous) previous.push(at);
      else fields.set(data.key, [at]);
    } else if (
      (isRuntimeCall(i, IR_DYN_DELETE_STRICT_HELPER) || isRuntimeCall(i, IR_DYN_DELETE_SLOPPY_HELPER)) &&
      i.args[0] === alias
    ) {
      const key = constantKeyOf(defs, i.args[1]!);
      if (key === undefined) break;
      for (const row of fields.get(key) ?? []) edits.set(row, null);
      fields.delete(key);
      edits.set(at, i.result === null ? null : { ...booleanConst(true, i.result), site: i.site });
      end = at + 1;
    } else if (
      edits.size &&
      word !== undefined &&
      i.kind === "dyn.member_set" &&
      i.recv === alias &&
      i.result === null &&
      i.value !== owner &&
      i.value !== alias
    ) {
      const key = constantKeyOf(defs, i.key);
      if (key === undefined || OBJECT_PROTOTYPE_KEYS.has(key) || fields.has(key)) break;
      edits.set(at, { ...realmCall("js.object.define-data", [owner, i.key, i.value, word]), site: i.site });
      fields.set(key, [at]);
      end = at + 1;
    } else break;
  }
  if (!edits.size || forcesMiss()) return;
  const run: IrInstr[] = [];
  for (let at = start; at < end; at++) {
    const change = edits.get(at);
    if (change !== null) run.push(change ?? buffer[at]!);
  }
  return { run, end };
}
