// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet, localSet, localSlotTable } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { PhysicalTypeEntry } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { checkedNestedPredicates } from "./nested-field-proof.js";
import { nestedFalseFields, type NestedReceiverPlan } from "./nested-receiver-fields.js";
import { emitFalseFieldTests } from "./literal-field-tests.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { boundFieldValue, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

// local.get owner, key, diagnostic, fused Get, save, reload, key, diagnostic,
// fused Get, truth, if. A terminal run bounds both the search and the live-out proof.
const CONDITION = 11;
const MAX_GROUP = 4;

type Block = Extract<NeutralInstr, { op: "block" }>;
const guards = new WeakMap<
  NeutralInstr,
  { layout: number; scratch: readonly LocalDef[]; base: number; checks: NeutralInstr[] }
>();

// Physical map exposure reconstructs structured instructions even when their
// checks are unchanged. Require all straight-line leaves and branch operands
// to still be the original instructions.
function sameChecks(left: NeutralInstr[] = [], right: NeutralInstr[] = []): boolean {
  return left.length === right.length && left.every((op, i) => sameCheck(op, right[i]));
}

function sameCheck(original: NeutralInstr, current: NeutralInstr | undefined): boolean {
  if (original === current) return true;
  if (original.op === "block" && current?.op === "block")
    return (
      original.blockType.kind === "empty" &&
      current.blockType.kind === "empty" &&
      sameChecks(original.body, current.body)
    );
  if (original.op !== "if" || current?.op !== "if") return false;
  const left = original.blockType,
    right = current.blockType;
  const sameType =
    (left.kind === "empty" && right.kind === "empty") ||
    (left.kind === "val" && right.kind === "val" && left.type.kind === "i32" && right.type.kind === "i32");
  return sameType && sameChecks(original.then, current.then) && sameChecks(original.else, current.else);
}

/** This producer owns the entire check block and all of its scratch locals.
 * A consumer can reuse the checks with a different return value. Keep the
 * original block boundary, since failed checks target that boundary. */
export function trailingFieldGuard(op: NeutralInstr | undefined) {
  if (op?.op !== "block" || op.blockType.kind !== "empty" || !op.body[0]) return;
  const guard = guards.get(op.body[0]);
  if (
    !guard ||
    op.body.length !== guard.checks.length + 2 ||
    !guard.checks.every((check, i) => sameCheck(check, op.body[i])) ||
    op.body.at(-1)?.op !== "return"
  )
    return;
  return { ...guard, block: op, answer: op.body.at(-2) };
}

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
  nested?: NestedReceiverPlan,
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
      const source = nestedFalseFields(slots, nested, layout, slot, keys, table.at);
      const slow = [
        ...boundFieldValue(slots, localGet(layout), slot),
        localSet(table.at.value),
        ...emitFalseFieldTests(slots, test, table.at, keys, source),
      ];
      const checks = source ? checkedNestedPredicates(mod, slots, nested, layout, keys, slow) : slow;
      const block: Block = { op: "block", blockType: { kind: "empty" }, body: [...checks, answer, { op: "return" }] };
      guards.set(checks[0]!, { layout, scratch: table.locals, base, checks });
      return block;
    },
  };
}
