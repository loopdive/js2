// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { i32Const as n, localGet as get, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { guardExistingRecord } from "./compact-record-access.js";
import { lastInline, storeValue, type RecordLayout } from "./compact-record-storage.js";
import { inspectReceiverSites, literalLocals } from "./receiver-helper-sites.js";
import { literalPropertyKey } from "./literal-property-key.js";

type Children = (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

function replaceSlot(d: RecordLayout, setter: number, typeIdx: number, position: number): WasmFunction<NeutralInstr> {
  const owner = 4;
  return {
    name: "__replace_compact_slot_" + position,
    typeIdx,
    exported: false,
    locals: [{ name: "owner", type: nullableRef(d.record) }],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(1),
          { op: "object.is", type: d.hashedString },
          { op: "i32.eqz" },
          { op: "br_if", depth: 0 },
          ...guardExistingRecord(d, 0, owner, [{ key: get(1), position }]),
          // A live compact slot always holds a writable own data property.
          // Deletion and descriptor changes materialize the record.
          ...storeValue(d, owner, position, 2, "replace"),
          n(1),
          { op: "return" },
        ],
      },
      get(0),
      get(1),
      get(2),
      get(3),
      { op: "call", funcIdx: setter },
    ],
  };
}

/** The shared initializer predicts a position even in a different function.
 * The evaluated base and receiver must agree. A live key check authorizes
 * the store, so a literal used for selection need not dominate the call. */
export function specializeSingleRecordWrites<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: RecordLayout,
  setter: number,
  initialPosition: (key: number) => number | undefined,
  children: Children,
): M {
  const typeIdx = mod.functions[setter]!.typeIdx;
  const signature = indexPhysicalTypes(mod.types).entries[typeIdx]?.definition;
  if (
    signature?.kind !== "func" ||
    signature.params.length !== 4 ||
    signature.params.some((p) => p.kind !== "anyref") ||
    signature.results.length !== 1 ||
    signature.results[0]?.kind !== "i32"
  )
    return mod;

  const matches = directCallMatcher(mod);
  const helpers = new Map<number, number>();
  const extra: WasmFunction<NeutralInstr>[] = [];
  const functions = mod.functions.map((fn, index) => {
    if (index === setter) return fn;
    let locals: ReturnType<typeof literalLocals> | undefined;
    const sites = new Map<NeutralInstr[], Map<number, number>>();
    inspectReceiverSites(fn, (ops, i, op) => {
      if (!matches(op, setter) || i < 4) return;
      const [base, key, value, receiver] = ops.slice(i - 4, i);
      if (
        base?.op !== "local.get" ||
        receiver?.op !== "local.get" ||
        base.index !== receiver.index ||
        (value?.op !== "local.get" && value?.op !== "global.get" && value?.op !== "object.null")
      )
        return;
      const literal =
        key?.op === "global.get"
          ? key.index
          : key?.op === "local.get"
            ? (locals ??= literalLocals(fn)).get(key.index)
            : undefined;
      if (literal === undefined || !literalPropertyKey(mod.globals[literal], d.hashedString)) return;
      const position = initialPosition(literal);
      if (position === undefined || position >= lastInline || forcesMiss()) return;
      let helper = helpers.get(position);
      if (helper === undefined) {
        helper = mod.functions.length + extra.length;
        helpers.set(position, helper);
        extra.push(replaceSlot(d, setter, typeIdx, position));
      }
      const row = sites.get(ops) ?? new Map<number, number>();
      sites.set(ops, row.set(i, helper));
    });
    if (!sites.size) return fn;

    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const known = memo.get(ops);
      if (known) return known;
      const row = sites.get(ops);
      const rewritten = ops.map((op, i): NeutralInstr => {
        const helper = row?.get(i);
        return helper === undefined ? children(op, rewrite) : { op: "call", funcIdx: helper };
      });
      memo.set(ops, rewritten);
      return rewritten;
    }
    return { ...fn, body: rewrite(fn.body) };
  });
  return extra.length ? { ...mod, functions: [...functions, ...extra] } : mod;
}
