// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet, localSet, localSlotTable } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { emitFalseFieldTests } from "./literal-field-tests.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { boundFieldValue, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

// local.get owner, key, diagnostic, fused Get, save, reload, key, diagnostic,
// fused Get, truth, if. A terminal run bounds both the search and the live-out proof.
const CONDITION = 11;
const MAX_GROUP = 4;

/** The receiver pass already established the stable owners and literal root keys
 * in reads. Reuse its proof only on the straight-line edge where no arm executes.
 * The only local written on that edge is the intermediate SSA value. */
export function trailingFieldTests(
  mod: PhysicalModuleStorage<NeutralInstr>,
  types: readonly PhysicalTypeEntry[],
  slots: NativeReceiverSlots,
  fused: number | undefined,
  ops: NeutralInstr[],
  reads: ReadonlyMap<number, number> | undefined,
) {
  const test = slots.fieldTest;
  if (!reads || !test || fused === undefined || ops.at(-1)?.op !== "return") return;
  const answer = ops.at(-2);
  if (answer?.op !== "local.get" && answer?.op !== "global.get" && answer?.op !== "call") return;
  const calls = directCallMatcher(mod);
  let start = ops.length - 2;
  const keys: number[] = [];
  let owner: number | undefined, root: number | undefined;
  while (keys.length < MAX_GROUP && start >= CONDITION) {
    const i = start - CONDITION;
    const candidate = reads.get(i);
    if (candidate === undefined || (root !== undefined && candidate !== root)) break;
    const base = ops[i],
      save = ops[i + 4],
      read = ops[i + 5],
      key = ops[i + 6],
      branch = ops[i + 10];
    if (
      base?.op !== "local.get" ||
      (owner !== undefined && base.index !== owner) ||
      !calls(ops[i + 3], fused) ||
      save?.op !== "local.set" ||
      read?.op !== "local.get" ||
      read.index !== save.index ||
      (answer.op === "local.get" && save.index === answer.index) ||
      key?.op !== "global.get" ||
      !literalPropertyKey(mod.globals[key.index], slots.hashedString) ||
      ops[i + 7]?.op !== "i32.const" ||
      !calls(ops[i + 8], fused) ||
      !calls(ops[i + 9], test.truth) ||
      branch?.op !== "if" ||
      branch.blockType.kind !== "empty" ||
      branch.else?.length
    )
      break;
    owner = base.index;
    root = candidate;
    keys.unshift(key.index);
    start = i;
  }
  if (keys.length < 2) return;

  // A fresh empty block cannot consume a value below its entry height. The
  // original return may call a producer, so only copy zero-argument calls.
  if (answer.op === "call") {
    const callee = mod.functions[physicalFunctionIndex(mod, answer.funcIdx)];
    const type = callee && types[callee.typeIdx]?.definition;
    if (type?.kind !== "func" || type.params.length !== 0 || type.results.length !== 1) return;
  }
  return {
    start,
    guard(layout: number, slot: number, base: number, locals: LocalDef[]): NeutralInstr {
      const table = localSlotTable(base, {
        value: { name: "chainValue", type: { kind: "anyref" } },
        map: { name: "chainMap", type: { kind: "ref_null", typeIdx: slots.propMap } },
        cell: { name: "chainCell", type: { kind: "ref_null", typeIdx: slots.propEntry } },
        key: { name: "chainKey", type: { kind: "ref_null", typeIdx: slots.hashedString } },
      });
      locals.push(...table.locals);
      // The first normal read loads this same live cell. A cleared value
      // (retirement, accessor or null) misses before a binder or getter runs.
      // All miss branches leave this block. The original code stays at its
      // original branch depth and runs once, from the first outstanding Get.
      return {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...boundFieldValue(slots, localGet(layout), slot),
          localSet(table.at.value),
          ...emitFalseFieldTests(slots, test, table.at, keys),
          answer,
          { op: "return" },
        ],
      };
    },
  };
}
