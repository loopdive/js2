// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get, localTee as tee, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { guardExistingRecord } from "./compact-record-access.js";
import { lastInline, loadValue, storeValue, type RecordLayout } from "./compact-record-storage.js";
import { literalPropertyKey } from "./literal-property-key.js";

type Children = (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
type Global = Extract<NeutralInstr, { op: "global.get" }>;
const empty = { kind: "empty" } as const;
const anyref = { kind: "anyref" } as const;

function keySource(operand: NeutralInstr, prefix: NeutralInstr[]): Global | undefined {
  if (operand.op === "global.get") return operand;
  if (operand.op !== "local.get") return;
  // The compiler saves the literal keys immediately before loading the
  // five call operands. Only these adjacent writes dominate the call.
  for (let i = prefix.length - 1; i > 0; i -= 2) {
    const save = prefix[i],
      key = prefix[i - 1];
    if (save?.op !== "local.set" || key?.op !== "global.get") return;
    if (save.index === operand.index) return key;
  }
}

export function replaceCompactRecordPairs(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: RecordLayout,
  replace: number,
  layouts: readonly number[][],
  children: Children,
): WasmFunction<NeutralInstr> {
  const local = arity + fn.locals.length;
  const previous = local + 1;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  let used = false;
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    const known = memo.get(ops);
    if (known) return known;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (const [i, op] of ops.entries()) {
      if (i < 5 || op.op !== "call" || physicalFunctionIndex(mod, op.funcIdx) !== replace) {
        out.push(children(op, rewrite));
        continue;
      }
      const [receiver, a, b, first, second] = ops.slice(i - 5, i);
      const prefix = ops.slice(Math.max(0, i - 11), i - 5);
      const keyA = a && keySource(a, prefix);
      const keyB = b && keySource(b, prefix);
      if (
        receiver?.op !== "local.get" ||
        first?.op !== "local.get" ||
        second?.op !== "local.get" ||
        !keyA ||
        !keyB ||
        keyA.index === keyB.index ||
        !literalPropertyKey(mod.globals[keyA.index], d.hashedString) ||
        !literalPropertyKey(mod.globals[keyB.index], d.hashedString)
      ) {
        out.push(op);
        continue;
      }
      const layout = layouts.find((keys) => keys.includes(keyA.index) && keys.includes(keyB.index));
      const positionA = layout?.indexOf(keyA.index) ?? -1;
      const positionB = layout?.indexOf(keyB.index) ?? -1;
      // Leave positions that can require a tail lookup to the shared helper.
      if (positionA < 0 || positionB < 0 || positionA >= lastInline || positionB >= lastInline || forcesMiss()) {
        out.push(op);
        continue;
      }
      const checks = [
        ...guardExistingRecord(d, receiver.index, local, [
          { key: keyB, position: positionB },
          { key: keyA, position: positionA },
        ]),
        ...loadValue(d, local, positionA),
        tee(previous),
        { op: "object.is_null" } as const,
        { op: "br_if", depth: 0 } as const,
        ...storeValue(d, local, positionA, first.index, "replace"),
        ...storeValue(d, local, positionB, second.index, "replace"),
        get(previous),
        { op: "br", depth: 1 } as const,
      ];
      out.splice(out.length - 5, 5, {
        op: "block",
        blockType: { kind: "val", type: anyref },
        body: [{ op: "block", blockType: empty, body: checks }, ...ops.slice(i - 5, i + 1)],
      });
      used = true;
    }
    return out;
  }
  const body = rewrite(fn.body);
  return used
    ? {
        ...fn,
        body,
        locals: [
          ...fn.locals,
          { name: "pairOwner", type: nullableRef(d.record) },
          { name: "pairPrevious", type: anyref },
        ],
      }
    : fn;
}
