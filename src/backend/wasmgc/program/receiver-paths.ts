// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { EQ_HEAP_TYPE } from "../../../runtime/wasmgc/values/prototype-receiver-bodies.js";
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";

/** Bounded provenance for consumers of an already evaluated Get. A path is a
 * profitability hint only. It never certifies the current value or its type. */
export function receiverPaths(body: Instr[], isRead: (op: Extract<Instr, { op: "call" }>) => boolean) {
  const writes = new Map<number, Array<[Instr[], number]>>();
  const visited = new WeakSet<Instr[]>();
  let containsGet = false;
  const scan = (ops: Instr[]): void => {
    if (visited.has(ops)) return;
    visited.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "call" && isRead(op)) containsGet = true;
      if (op.op === "local.set" || op.op === "local.tee") {
        const defs = writes.get(op.index) ?? [];
        defs.push([ops, i - 1]);
        writes.set(op.index, defs);
      }
      walkChildren(op, scan);
    }
  };
  scan(body);
  if (!containsGet) return;
  const fromProperty = (ops: Instr[], at: number, depth = 0): boolean => {
    if (depth > 10) return false;
    const op = ops[at];
    if (!op) return false;
    if (op.op === "call") return isRead(op);
    if (op.op === "local.tee") return fromProperty(ops, at - 1, depth + 1);
    if (op.op === "local.get") {
      const sites = writes.get(op.index);
      return !!sites?.length && sites.every(([body, i]) => fromProperty(body, i, depth + 1));
    }
    if (op.op === "block") return fromProperty(op.body, op.body.length - 1, depth + 1);
    return (
      op.op === "if" &&
      !!op.else &&
      fromProperty(op.then, op.then.length - 1, depth + 1) &&
      fromProperty(op.else, op.else.length - 1, depth + 1)
    );
  };

  return fromProperty;
}

/** The direct realm getter always yields a non-null builtin function struct,
 * so none of strict equality's primitive families can match. Keep its final
 * identity arm, including the eq check on the arbitrary (possibly null) Get.
 * A wrapper and its target remain distinct, just as in native strict equality. */
export function builtinIdentityComparison(typeIdx: number): WasmFunction {
  const get = (index: number): Instr => ({ op: "local.get", index });
  return {
    name: "__same_read_builtin",
    typeIdx,
    exported: false,
    locals: [],
    body: [
      get(0),
      { op: "ref.test", typeIdx: EQ_HEAP_TYPE },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          get(0),
          { op: "ref.cast", typeIdx: EQ_HEAP_TYPE },
          get(1),
          { op: "ref.cast", typeIdx: EQ_HEAP_TYPE },
          { op: "ref.eq" },
        ],
        else: [{ op: "i32.const", value: 0 }],
      },
    ],
  };
}
