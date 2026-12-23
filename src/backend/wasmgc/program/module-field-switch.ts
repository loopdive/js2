// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ifEmpty, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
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
    const saved = ops[at];
    const save = !direct && saved?.op === "local.set" ? saved : undefined;
    if (!direct) {
      if (!save || !local(ops[at + 2], save.index)) return;
      at += 3;
    }
    const test = ops[at],
      branch = ops[at + 1];
    if (!calls(test, identity) || branch?.op !== "if" || branch.blockType.kind !== "empty" || branch.then.length !== 2)
      return;
    const [key, result] = branch.then;
    if (key?.op !== "i32.const" || result?.op !== "local.set") return;
    if ([owner.index, scratch.index, save?.index].some((i) => i === subject.index || i === result.index)) return;
    return {
      subject: subject.index,
      result: result.index,
      end: at + 2,
      next: branch.else,
      prepare: [source, owner, ...ops.slice(valueStart, valueStart + 5)],
      scratch: scratch.index,
      save,
      hit: branch.then,
    };
  }
  function chain(ops: NeutralInstr[], start: number) {
    const first = row(ops, start);
    if (!first) return;
    const rows = [first];
    for (let next = first.next; next?.length; ) {
      const current = row(next, 0);
      if (
        !current ||
        current.end !== next.length ||
        current.subject !== first.subject ||
        current.result !== first.result ||
        rows.length === maximumCases
      )
        return;
      rows.push(current);
      next = current.next;
    }
    if (rows.length < minimumCases) return;
    const subject = get(first.subject);
    const object = { op: "object.is", type: slots.object } as const;
    // Only the subject needs the object proof for strict equality. The
    // other operand must be a live payload, never the null binder sentinel.
    const live = { op: "object.is", type: COMPARABLE_OBJECT } as const;
    const cast = { op: "object.as", type: COMPARABLE_OBJECT, nullable: true } as const;
    const eqz = { op: "i32.eqz" } as const;
    const fast: NeutralInstr[] = [subject, object, eqz, miss];
    for (const { prepare, scratch, save, hit } of rows) {
      fast.push(
        ...prepare,
        live,
        eqz,
        miss,
        ...(save ? [get(scratch), save] : []),
        subject,
        cast,
        get(scratch),
        cast,
        { op: "object.same" },
        ifEmpty([...hit, { op: "br", depth: 2 }]),
      );
    }
    fast.push({ op: "br", depth: 1 });
    return { fast, end: first.end };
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
          blockType: empty,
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
