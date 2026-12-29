// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Prove the loop's operation before dynamic addition and property access expand into dispatches. */
import { IR_DYN_ADD_FN } from "../../shared/contracts/dynamic-operator-helpers.js";
import type { IrDefinitions } from "../analysis/value-ranges.js";
import type { IrInstr, IrInstrForLoop, IrValueId } from "../core/nodes.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { isRuntimeCall } from "./dynamic-realm-calls.js";
import { listedEntry, walksList } from "./enumerable-counts.js";

function appends(
  add: IrInstr | undefined,
  write: IrInstr | undefined,
  slot: number,
  left: IrValueId | null,
  right: IrValueId | null,
) {
  return (
    isRuntimeCall(add, IR_DYN_ADD_FN) &&
    add.args[0] === left &&
    add.args[1] === right &&
    write?.kind === "slot.write" &&
    write.slotIndex === slot &&
    write.value === add.result
  );
}

function separator(body: readonly IrInstr[], slot: number) {
  const [read, text, box, add, write] = body;
  return (
    body.length === 5 &&
    read?.kind === "slot.read" &&
    read.slotIndex === slot &&
    text?.kind === "string.const" &&
    !text.message &&
    text.value.length === 1 &&
    box?.kind === "box" &&
    box.value === text.result &&
    appends(add, write, slot, read.result, box.result)
  );
}

/** The only use of a short-circuit result is its effect on the accumulator. */
function joins(body: readonly IrInstr[], key: number, index: number) {
  const [read, truth, sep, left, right, add, write] = body;
  if (body.length !== 7 || read?.kind !== "slot.read" || read.slotIndex === key || read.slotIndex === index)
    return false;
  const slot = read.slotIndex;
  return (
    truth?.kind === "dyn.truthy" &&
    truth.value === read.result &&
    sep?.kind === "if" &&
    sep.cond === truth.result &&
    !sep.else.length &&
    separator(sep.then, slot) &&
    left?.kind === "slot.read" &&
    left.slotIndex === slot &&
    right?.kind === "slot.read" &&
    right.slotIndex === key &&
    appends(add, write, slot, left.result, right.result)
  );
}

export function joinsTruthyKeys(loop: IrInstrForLoop, defs: IrDefinitions) {
  const [index, test] = loop.cond;
  if (index?.kind !== "slot.read" || test?.kind !== "binary") return false;
  const length = defs.get(test.rhs);
  if (length?.kind !== "call" || calledIntrinsic(length) !== "js.object.key-list-length") return false;
  const keys = defs.get(length.args[0]!);
  if (keys?.kind !== "call" || calledIntrinsic(keys) !== "js.object.for-in-keys") return false;
  if (!walksList(loop, index.slotIndex, test.rhs, keys.result!)) return false;
  const owner = keys.args[0]!;
  const entry = listedEntry(loop, owner);
  if (!entry || entry.body.length !== 5) return false;
  const [bind, read, get, truth, hit] = entry.body;
  return (
    bind?.kind === "slot.write" &&
    bind.value === entry.key &&
    bind.slotIndex !== index.slotIndex &&
    read?.kind === "slot.read" &&
    read.slotIndex === bind.slotIndex &&
    get?.kind === "dyn.member_get" &&
    get.recv === owner &&
    get.key === read.result &&
    truth?.kind === "dyn.truthy" &&
    truth.value === get.result &&
    hit?.kind === "if" &&
    hit.cond === truth.result &&
    !hit.else.length &&
    joins(hit.then, bind.slotIndex, index.slotIndex)
  );
}
