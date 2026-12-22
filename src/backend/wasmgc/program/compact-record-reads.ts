// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { guardLiveRecord } from "./compact-record-access.js";
import { loadValue, nullable, readKey, RECORD_WIDTH, type RecordLayout } from "./compact-record-storage.js";

type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
const empty = { kind: "empty" } as const;
const width = 5;

// The fused getter takes a receiver local, an immutable string global and a diagnostic index.
// Constructor order predicts the positions. Only exact live key identities authorize direct loads.
function readGroup(ops: NeutralInstr[], start: number, receiver: number, fused: number, layouts: readonly number[][]) {
  const reads: { key: Extract<NeutralInstr, { op: "global.get" }>; save: NeutralInstr }[] = [];
  for (let i = start; i < ops.length && reads.length < RECORD_WIDTH; i += width) {
    const base = ops[i],
      key = ops[i + 1],
      call = ops[i + 3],
      save = ops[i + 4];
    if (
      base?.op !== "local.get" ||
      base.index !== receiver ||
      key?.op !== "global.get" ||
      ops[i + 2]?.op !== "i32.const" ||
      call?.op !== "call" ||
      call.funcIdx !== fused ||
      save?.op !== "local.set"
    )
      break;
    reads.push({ key, save });
    if (save.index === receiver) break;
  }
  if (reads.length < 2) return;
  const layout = layouts.find((keys) => reads.every(({ key }) => keys.includes(key.index)));
  if (layout) return reads.map(({ key, save }) => ({ key, save, slot: layout.indexOf(key.index) }));
}

export function groupRecordReads(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: RecordLayout,
  fused: number,
  layouts: readonly number[][],
  children: Children,
): WasmFunction<NeutralInstr> {
  const owner = arity + fn.locals.length;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  let used = false;
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.op === "local.get" && ops[i + width + 3]?.op === "call") {
        const group = readGroup(ops, i, op.index, fused, layouts);
        if (group) {
          const end = i + width * group.length;
          // Even a miss on the last key must run the first getter exactly once, in source order.
          const checks = guardLiveRecord(d, op.index, owner);
          for (const { key, slot } of group) {
            checks.push(
              get(owner),
              ...readKey(d, slot),
              key,
              { op: "object.as", type: d.hashedString },
              { op: "object.same" },
              { op: "i32.eqz" },
              { op: "br_if", depth: 0 },
            );
          }
          for (const { save, slot } of group) checks.push(...loadValue(d, owner, slot), save);
          checks.push({ op: "br", depth: 1 });
          out.push({
            op: "block",
            blockType: empty,
            body: [{ op: "block", blockType: empty, body: checks }, ...ops.slice(i, end)],
          });
          used = true;
          i = end - 1;
          continue;
        }
      }
      out.push(children(op, rewrite));
    }
    return out;
  }
  const body = rewrite(fn.body);
  return used ? { ...fn, locals: [...fn.locals, { name: "readGroupOwner", type: nullable(d.record) }], body } : fn;
}
