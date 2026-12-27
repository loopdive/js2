// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

type Children = (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
const empty = { kind: "empty" } as const;
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const local = (op: NeutralInstr | undefined, i: number) => op?.op === "local.get" && op.index === i;
const minimumCases = 6;
const maximumCases = 32;

// A forwarded value may be observed after the switch. Keep both instructions.
function forwards(store: NeutralInstr | undefined, load: NeutralInstr | undefined) {
  return store?.op === "local.set" && local(load, store.index);
}

function caseBranch(branch: NeutralInstr | undefined) {
  if (branch?.op !== "if" || branch.then[0]?.op !== "i32.const") return;
  const type = branch.blockType;
  if (type.kind === "empty") {
    if (branch.then.length === 2 && branch.then[1]?.op === "local.set") return branch;
  } else if (type.kind === "val" && type.type.kind === "i32" && branch.then.length === 1) return branch;
}

/** The original chain is replayable on a miss because every preceding read
 * had a non-null live data payload and every comparison was object identity.
 * Emit the same local assignments, including the module reader's scratch. */
export function specializeModuleSwitches<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  vector: number,
  length: number,
  binder: number,
  identity: number,
  candidates: ReadonlySet<number>,
  children: Children,
): M {
  const calls = (op: NeutralInstr | undefined, fn: number) =>
    op?.op === "call" && physicalFunctionIndex(mod, op.funcIdx) === fn;
  function row(ops: NeutralInstr[], start: number) {
    const source = ops[start],
      owner = ops[start + 1];
    if (source?.op !== "global.get" || owner?.op !== "local.set") return;
    let at = start + 2;
    const direct = ops[at]?.op === "local.get";
    const subject = direct ? ops[at++] : ops[at + 8];
    const valueStart = at;
    const [table, slot, cell, value, scratch, nil, read] = ops.slice(at, at + 7);
    if (
      subject?.op !== "local.get" ||
      table?.op !== "global.get" ||
      table.index !== vector ||
      slot?.op !== "i32.const" ||
      slot.value < 0 ||
      slot.value >= length ||
      cell?.op !== "sequence.get" ||
      cell.type !== slots.propMap ||
      value?.op !== "record.get" ||
      value.type !== slots.propEntry ||
      value.field !== PROP_ENTRY_FIELD.value ||
      scratch?.op !== "local.tee" ||
      nil?.op !== "object.is_null" ||
      read?.op !== "if" ||
      read.blockType.kind !== "val" ||
      read.blockType.type.kind !== "anyref" ||
      read.else?.length !== 1 ||
      !local(read.else[0], scratch.index) ||
      read.then.length !== 5 ||
      !local(read.then[0], owner.index) ||
      read.then[1]?.op !== "global.get" ||
      read.then[2]?.op !== "i32.const" ||
      read.then[3]?.op !== "i32.const" ||
      read.then[3].value !== slot.value ||
      !calls(read.then[4], binder)
    )
      return;
    at += 7;
    if (owner.index === subject.index || scratch.index === subject.index) return;
    let operands: NeutralInstr[] = [subject];
    let right = scratch.index;
    if (!direct) {
      const save = ops[at];
      if (save?.op !== "local.set" || save.index === subject.index) return;
      right = save.index;
      const start = at;
      at += 2; // local.set value, local.get subject
      const relay = ops[at];
      if (relay?.op === "local.set") {
        if (relay.index === right || relay.index === subject.index || !forwards(relay, ops[at + 1])) return;
        at += 2;
      }
      if (!local(ops[at], right)) return;
      operands = [get(scratch.index), ...ops.slice(start, at)];
      at++;
    }
    const branch = caseBranch(ops[at + 1]);
    if (!calls(ops[at], identity) || !branch) return;
    return {
      subject: subject.index,
      branch,
      operands,
      right,
      end: at + 2,
      prepare: [source, owner, ...ops.slice(valueStart, valueStart + 5)],
    };
  }
  function chain(ops: NeutralInstr[], start: number) {
    const first = row(ops, start);
    if (!first) return;
    const rows = [{ ...first, tail: [] as NeutralInstr[] }];
    const type = first.branch.blockType;
    let rest = first.branch.else;
    while (rest?.length) {
      if (type.kind === "val" && rest.length === 1 && rest[0]?.op === "i32.const") break;
      if (rows.length === maximumCases) return;
      const current = row(rest, 0);
      if (!current || current.subject !== first.subject || current.branch.blockType.kind !== type.kind) return;
      const tail = rest.slice(current.end);
      if (tail.length && !(type.kind === "val" && tail.length === 2 && forwards(tail[0], tail[1]))) return;
      rows.push({ ...current, tail });
      rest = current.branch.else;
    }
    if (rows.length < minimumCases || (type.kind === "val" && !rest?.length)) return;
    const subject = get(first.subject);
    const object = { op: "object.is", type: slots.object } as const;
    const live = { op: "object.is", type: COMPARABLE_OBJECT } as const;
    const cast = { op: "object.as", type: COMPARABLE_OBJECT, nullable: true } as const;
    const eqz = { op: "i32.eqz" } as const;
    // Retain the original result flow. Each enclosing else adds one
    // label between a failed payload check and the original chain.
    for (let i = rows.length - 1; i >= 0; i--) {
      const { prepare, operands, right, branch, tail } = rows[i]!;
      rest = [
        ...prepare,
        live,
        eqz,
        { op: "br_if", depth: i },
        ...operands,
        cast,
        get(right),
        cast,
        { op: "object.same" },
        { ...branch, ...(rest ? { else: rest } : {}) },
        ...tail,
      ];
    }
    const fast: NeutralInstr[] = [subject, object, eqz, miss, ...rest!, { op: "br", depth: 1 }];
    return { fast, type, end: first.end };
  }
  const functions = mod.functions.map((fn, i) => {
    if (!candidates.has(i)) return fn;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    let changed = false;
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const known = memo.get(ops);
      if (known) return known;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        const match = op.op === "global.get" && chain(ops, i);
        if (!match) {
          out.push(children(op, rewrite));
          continue;
        }
        changed = true;
        out.push({
          op: "block",
          blockType: match.type,
          body: [{ op: "block", blockType: empty, body: match.fast }, ...ops.slice(i, match.end)],
        });
        i = match.end - 1;
      }
      return out;
    }
    const body = rewrite(fn.body);
    return changed ? { ...fn, body } : fn;
  });
  return { ...mod, functions };
}
