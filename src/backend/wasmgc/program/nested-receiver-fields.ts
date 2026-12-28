// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  globalGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { callersOf } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { asciiTokenRegionOperand } from "../../../shared/contracts/ascii-token-region.js";
import { descriptorUse, ordinaryOwnerBefore } from "./own-layout-read.js";
import { checkedMap } from "./literal-field-tests.js";
import { oneBlockDeeper } from "../../../wasm/model/branch-targets.js";
import { nestedPredicateHit, proofHit, reserveNestedProof, type NestedProof } from "./nested-field-proof.js";
import type { ReceiverFieldOwner } from "./receiver-field-storage.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { boundRead } from "./receiver-written-values.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const exit: NeutralInstr = { op: "br_if", depth: 0 };
const ret: NeutralInstr = { op: "return" };
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
type Readers = { value?: number; predicate?: number };

// A method call can push its receiver, saved callee and earlier arguments
// between saving the root and reading the leaf. Only stack-local copies
// are transparent. Stop at any operation that could run JS or change a local.
function nestedArgument(ops: NeutralInstr[], start: number) {
  const save = ops[start];
  if (save?.op !== "local.set") return;
  for (let at = start + 1; at <= start + 5; at++) {
    const load = ops[at];
    if (load?.op !== "local.get") return;
    if (load.index !== save.index) continue;
    const key = ops[at + 1];
    if (key?.op !== "global.get") return;
    return { save, load, key, prefix: ops.slice(start + 1, at), next: at + 2 };
  }
}

export function nestedReceiverCandidates(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  fused: number | undefined,
) {
  const groups = new Map<number, Map<number, number>>();
  const match = directCallMatcher(mod);
  function count(root: number, ops: NeutralInstr[], i: number) {
    if (fused === undefined || !match(ops[i + 3], fused)) return;
    const argument = nestedArgument(ops, i + 4);
    if (!argument) return;
    const { key, next } = argument;
    if (
      !literalPropertyKey(mod.globals[key.index], slots.hashedString) ||
      ops[next]?.op !== "i32.const" ||
      !match(ops[next + 1], fused)
    )
      return;
    let leaves = groups.get(root);
    if (!leaves) groups.set(root, (leaves = new Map()));
    leaves.set(key.index, (leaves.get(key.index) ?? 0) + 1);
  }
  // Reserve one bounded group for a repeatedly traversed root. Singletons
  // can still be hot on a loop edge. Never displace an existing layout slot.
  function reserve(indices: ReadonlyMap<number, number>, start: number, limit: number): NestedReceiverPlan | undefined {
    const total = (keys: Map<number, number>) => [...keys.values()].reduce((a, b) => a + b, 0);
    const best = [...groups]
      .filter(([key, leaves]) => indices.has(key) && leaves.size >= 2 && total(leaves) >= 16)
      .sort((a, b) => total(b[1]) - total(a[1]))[0];
    if (!best || start + 3 > limit || fused === undefined) return;
    const [root, leaves] = best;
    const fields = new Map(
      [...leaves]
        .sort((a, b) => b[1] - a[1])
        .slice(0, Math.min(12, limit - start - 1))
        .map(([key], i) => [key, start + 1 + i]),
    );
    return {
      root,
      rootSlot: indices.get(root)!,
      marker: start,
      fields,
      fused,
      owner: {
        marker: start,
        object: slots.object,
        stores: new WeakMap<NeutralInstr, NeutralInstr[]>(),
        guards: new WeakMap<NeutralInstr, { original: NeutralInstr[]; typed: NeutralInstr[] }>(),
      },
    };
  }
  return { count, reserve };
}

export interface NestedReceiverPlan {
  root: number;
  rootSlot: number;
  marker: number;
  fields: ReadonlyMap<number, number>;
  fused: number;
  owner: Required<ReceiverFieldOwner>;
  proof?: NestedProof;
  refill?: number;
}

function nestedOwner(s: NativeReceiverSlots, plan: NestedReceiverPlan, layout: number, root: number): NeutralInstr[] {
  const original: NeutralInstr[] = [
    get(root),
    { op: "object.is", type: s.object },
    { op: "i32.eqz" },
    exit,
    get(root),
    { op: "object.as", type: s.object },
    { op: "record.get", type: s.object, field: OBJECT_FIELD.flags },
    exit,
    get(root),
    { op: "object.as", type: s.object },
    get(layout),
    n(plan.marker),
    { op: "sequence.get", type: receiverViewType(s) },
    { op: "record.get", type: s.propEntry, field: PROP_ENTRY_FIELD.value },
    { op: "object.as", type: s.object, nullable: true },
    { op: "object.same" },
    { op: "i32.eqz" },
  ];
  const marker = (): NeutralInstr[] => [
    get(layout),
    { op: "record.get", type: receiverViewType(s), field: plan.marker },
  ];
  // Match a non-null owner by identity. The dedicated field supplies the
  // object type on that edge. The general eq carrier check admits even a
  // module with foreign anyref values, and late eqref projection removes its
  // cast on closed modules. Flags must still be read from the live owner.
  const typed: NeutralInstr[] = [
    get(root),
    { op: "object.is", type: COMPARABLE_OBJECT },
    { op: "i32.eqz" },
    exit,
    get(root),
    { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
    ...marker(),
    { op: "object.same" },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [
        ...marker(),
        { op: "record.get", type: s.object, field: OBJECT_FIELD.flags },
        { op: "br_if", depth: 1 },
        n(0),
      ],
      else: [n(1)],
    },
  ];
  plan.owner.guards.set(original[0]!, { original, typed });
  return original;
}

// Use the typed owner field when private storage can prove it. The array
// form remains valid on modules where that storage projection declines.
function warmOwner(s: NativeReceiverSlots, plan: NestedReceiverPlan, layout: number, root: number, owner: number) {
  const original = [...nestedOwner(s, plan, layout, root), exit];
  const typed: NeutralInstr[] = [
    get(root),
    { op: "object.is", type: COMPARABLE_OBJECT },
    { op: "i32.eqz" },
    exit,
    get(root),
    { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
    get(layout),
    { op: "record.get", type: receiverViewType(s), field: plan.marker },
    tee(owner),
    { op: "object.same" },
    { op: "i32.eqz" },
    exit,
    get(owner),
    { op: "record.get", type: s.object, field: OBJECT_FIELD.flags },
    exit,
  ];
  plan.owner.guards.set(original[0]!, { original, typed });
  return original;
}

/** No JS runs on the all-false edge. Check the owner once, then read
 * the live cells in order. A cold marker resumes the original tests,
 * whose first eligible Get binds the group for later invocations. */
export function nestedFalseFields(
  s: NativeReceiverSlots,
  plan: NestedReceiverPlan | undefined,
  layout: number,
  slot: number,
  keys: readonly number[],
  at: { value: number; cell: number },
) {
  if (!plan || slot !== plan.rootSlot || !keys.every((key) => plan.fields.has(key))) return;
  return {
    guard: [...nestedOwner(s, plan, layout, at.value), exit],
    read: (key: number): NeutralInstr[] => [
      get(layout),
      n(plan.fields.get(key)!),
      { op: "sequence.get", type: receiverViewType(s) },
      set(at.cell),
      ...maskOwnDataEntryFlags(s.propEntry, at.cell),
      exit,
      get(at.cell),
      { op: "record.get", type: s.propEntry, field: PROP_ENTRY_FIELD.value },
    ],
  };
}
// The only writer of these private slots is this JS-free refill. Grow
// relocates the same cells. Deletion tombstones and accessor conversion
// changes flags in place. Never use a cached absence to answer a Get.
function appendNestedRefill(
  mod: Pick<PhysicalModuleStorage<NeutralInstr>, "types" | "functions">,
  s: NativeReceiverSlots,
  plan: NestedReceiverPlan,
  sentinel: number,
) {
  plan.refill = mod.functions.length;
  const view = receiverViewType(s),
    entry = s.propEntry;
  const store = (slot: number): NeutralInstr[] => [get(0), n(slot), get(3), { op: "sequence.set", type: view }];
  const nil: NeutralInstr = { op: "object.null", type: ANY_OBJECT };
  const body: NeutralInstr[] = [
    get(0),
    globalGet(sentinel + 1),
    { op: "object.same" },
    exit,
    ...checkedMap(s, 1, 2, true),
  ];
  for (const [key, slot] of plan.fields)
    body.push(
      get(1),
      { op: "object.as", type: s.object },
      globalGet(key),
      { op: "call", funcIdx: s.findOwn },
      tee(3),
      { op: "object.is_null" },
      ifEmpty([globalGet(sentinel), set(3)]),
      ...store(slot),
    );
  // A fresh private marker owns the exact nested object, never its
  // mutable outer descriptor. Publish only after replacing all siblings.
  // Keep the exact array fallback until storage selection. Only this
  // checkedMap-dominated, terminal store may publish the raw owner.
  const publish: NeutralInstr[] = [
    { op: "object.null", type: COMPARABLE_OBJECT },
    get(1),
    n(flags.tombstone),
    n(0),
    nil,
    nil,
    { op: "record.new", type: entry },
    set(3),
    ...store(plan.marker),
  ];
  plan.owner.stores.set(publish.at(-1)!, publish);
  body.push(...publish, n(1), ret);

  const typeIdx = indexPhysicalTypes(mod.types).entries.length;
  mod.types.push({ kind: "func", params: [nullableRef(view), anyref], results: [i32] });
  return (
    mod.functions.push({
      name: "__bind_nested_fields",
      exported: false,
      typeIdx,
      locals: [
        { name: "nestedMap", type: nullableRef(s.propMap) },
        { name: "nestedEntry", type: nullableRef(entry) },
      ],
      body: [block(body), n(0)],
    }) - 1
  );
}
export function lowerNestedReceiverReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  s: NativeReceiverSlots,
  plan: NestedReceiverPlan,
  binder: number,
  sentinel: number,
  readers: Readers,
  bind?: number,
): M {
  const view = receiverViewType(s),
    entry = s.propEntry;
  const match = directCallMatcher(mod);
  const functions = [...mod.functions],
    types = [...mod.types];
  let nextType = indexPhysicalTypes(types).entries.length;
  const append = (name: string, params: ValType[], results: ValType[], locals: ValType[], body: NeutralInstr[]) => {
    types.push({ kind: "func", params, results });
    return (
      functions.push({
        name,
        exported: false,
        typeIdx: nextType++,
        locals: locals.map((type, i) => ({ name: "nested" + i, type })),
        body,
      }) - 1
    );
  };
  const loadSlot = (layout: number, slot: number): NeutralInstr[] => [
    get(layout),
    n(slot),
    { op: "sequence.get", type: view },
  ];
  const value: NeutralInstr = { op: "record.get", type: entry, field: PROP_ENTRY_FIELD.value };

  const helpers = new Map<string, number>();
  function reader(key: number, slot: number, target: number, predicate: boolean, cold: boolean) {
    const id = key + "/" + target + "/" + cold,
      existing = helpers.get(id);
    if (existing !== undefined) return existing;
    if (bind === undefined) {
      bind = appendNestedRefill({ types, functions }, s, plan, sentinel);
      nextType++;
    }
    const truth: NeutralInstr[] = predicate
      ? [tee(4), { op: "object.is_null" }, ifEmpty([n(0), ret]), get(4), { op: "call", funcIdx: s.fieldTest!.truth }]
      : [];
    const fallback: NeutralInstr[] = [get(1), globalGet(key)];
    if (target !== plan.fused) fallback.push({ op: "object.as", type: s.hashedString });
    fallback.push(get(2), { op: "call", funcIdx: target });
    const refill: NeutralInstr[] = [get(0), get(1), { op: "call", funcIdx: bind }, { op: "i32.eqz" }];
    const index = append(
      cold
        ? `__module_cold_chunk_nested_${functions.length}`
        : predicate
          ? "__test_nested_field"
          : "__read_nested_field",
      [nullableRef(view), anyref, i32],
      [predicate ? i32 : anyref],
      [nullableRef(entry), ...(predicate ? [anyref] : [])],
      [
        block([
          ...(cold
            ? [...refill, exit]
            : [...nestedOwner(s, plan, 0, 1), ifEmpty([...refill, { op: "br_if", depth: 1 }])]),
          ...loadSlot(0, slot),
          set(3),
          ...maskOwnDataEntryFlags(entry, 3),
          exit,
          get(3),
          value,
          ...truth,
          ret,
        ]),
        ...fallback,
      ],
    );
    helpers.set(id, index);
    return index;
  }

  const signatures = indexPhysicalTypes(mod.types).entries;
  // Inlining every leaf duplicates the owner guard in cold functions. Prefer
  // the most frequent literal in the already selected root group and cap the
  // smaller predicate allocation separately.
  const hotSlot = plan.fields.values().next().value;
  let valueBudget = 96;
  let predicateBudget = 8;
  function rewriteFunction(fn: (typeof functions)[number]) {
    const sig = signatures[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return fn;
    const locals = [...fn.locals];
    const scratch = (name: string, type: ValType) => {
      const index = sig.params.length + locals.length;
      locals.push({ name, type });
      return index;
    };
    let owner: number | undefined;
    let cell: number | undefined;
    let payload: number | undefined;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const prior = memo.get(ops);
      if (prior) return prior;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (op.op === "local.get" && ops[i + 2]?.op === "sequence.get") {
          const read = boundRead(ops, i, s, (o) => match(o, binder));
          if (read && read.slot === plan.rootSlot && read.key === plan.root) {
            const arg = nestedArgument(ops, read.end);
            if (arg && arg.save.index !== read.view && plan.fields.has(arg.key.index)) {
              const { save, load, key, prefix, next } = arg;
              const cast = ops[next];
              const typed = cast?.op === "object.as" && !cast.nullable && cast.type === s.hashedString;
              const end = next + (typed ? 2 : 1);
              const diagnostic = ops[end - 1],
                call = ops[end];
              const target = typed
                ? [readers.predicate, readers.value].find((id) => id !== undefined && match(call, id))
                : match(call, plan.fused)
                  ? plan.fused
                  : undefined;
              if (diagnostic?.op === "i32.const" && target !== undefined && !forcesMiss()) {
                const slot = plan.fields.get(key.index)!;
                const predicate = target === readers.predicate;
                const inline = predicate
                  ? predicateBudget > 0
                  : (slot === hotSlot || prefix.length > 0) && valueBudget > 0;
                const resume: NeutralInstr[] = [
                  get(read.view),
                  load,
                  diagnostic,
                  {
                    op: "call",
                    funcIdx: reader(key.index, slot, target, predicate, inline),
                  },
                ];
                const original = ops.slice(i, read.end + 1);
                // The inline budget bounds cold probe expansion. The shared
                // proof can still serve a live cell with an outlined fallback.
                const live = plan.proof?.live.has(key.index);
                const covered = predicate ? plan.proof?.predicates.size : inline || live;
                // The exact bound root read writes only its cache and the saved
                // result. A prefix cannot reference the result by construction.
                const movable = !prefix.some((op) => op.op === "local.get" && op.index === read.cached);
                const proof = covered && read.cached !== read.view && movable ? plan.proof : undefined;
                let fallback = resume;
                if (inline) {
                  if (predicate) predicateBudget--;
                  else valueBudget--;
                  owner ??= scratch("nestedOwner", nullableRef(s.object));
                  cell ??= scratch("nestedCell", nullableRef(entry));
                  const output = { kind: "val", type: predicate ? i32 : anyref } as const;
                  const probe: NeutralInstr[] = [
                    ...warmOwner(s, plan, read.view, save.index, owner),
                    ...loadSlot(read.view, slot),
                    set(cell),
                    ...maskOwnDataEntryFlags(entry, cell),
                    exit,
                    get(cell),
                    value,
                  ];
                  if (predicate) {
                    const test = s.fieldTest!;
                    payload ??= scratch("nestedPayload", anyref);
                    probe.push(
                      tee(payload),
                      { op: "object.is", type: test.boolean },
                      {
                        op: "if",
                        blockType: output,
                        then: [
                          get(payload),
                          { op: "object.as", type: test.boolean },
                          { op: "record.get", type: test.boolean, field: 0 },
                        ],
                        else: [
                          get(payload),
                          { op: "object.is_null" },
                          {
                            op: "if",
                            blockType: output,
                            then: [n(0)],
                            else: [get(payload), { op: "call", funcIdx: test.truth }],
                          },
                        ],
                      },
                    );
                  }
                  const slow: NeutralInstr = {
                    op: "block",
                    blockType: output,
                    body: [block([...probe, { op: "br", depth: 1 }]), ...resume],
                  };
                  fallback = [slow];
                }
                if (proof) {
                  const guard = predicate
                    ? nestedPredicateHit(mod, proof, read.view, key.index)
                    : proofHit(proof, read.view);
                  if (!predicate && slot !== hotSlot && !live) {
                    // A missing optional argument must not disable the shared
                    // proof for all methods. The proof covers the root and the
                    // nested owner. Check just this leaf's live flags locally.
                    guard.push({
                      op: "if",
                      blockType: { kind: "val", type: i32 },
                      then: [
                        ...loadSlot(read.view, slot),
                        set(cell!),
                        ...maskOwnDataEntryFlags(entry, cell!),
                        { op: "i32.eqz" },
                      ],
                      else: [n(0)],
                    });
                  } else if (!predicate) proof.live.add(key.index);
                  out.push(...prefix, ...guard, {
                    op: "if",
                    blockType: { kind: "val", type: predicate ? i32 : anyref },
                    // The original root Get supplies both locals, even on a
                    // predicate hit. Either can remain live after the branch.
                    then: [
                      ...loadSlot(read.view, plan.rootSlot),
                      value,
                      tee(read.cached),
                      save,
                      ...(predicate ? [n(0)] : [...loadSlot(read.view, slot), value]),
                    ],
                    else: [...original, ...fallback],
                  });
                } else out.push(...original, ...prefix, ...fallback);
                i = end;
                continue;
              }
            }
          }
        }
        out.push(rewriteChildren(op, rewrite));
      }
      return out;
    }
    return { ...fn, body: rewrite(fn.body), locals };
  }
  const binds = callersOf(mod, [binder]);
  for (const [i, fn] of mod.functions.entries()) {
    if (binds(fn.body)) functions[i] = rewriteFunction(fn);
  }
  return helpers.size ? { ...mod, functions, types } : mod;
}

type CursorRoot = { end: number; key: number; use: { save: { index: number } } };
type Probe = { at: number; save: { index: number } };

/** A checked root descriptor must feed this exact ordinary owner test.
 * Only two scratch assignments disappear. The first payload overwrites
 * raw, and the second probe will consume the saved cell instead of base. */
function cursorOwnerPrefix(
  ops: NeutralInstr[],
  s: Pick<NativeReceiverSlots, "object" | "propEntry">,
  root: CursorRoot,
  first: Probe,
  last: Probe,
  base: number,
) {
  if (root.end + 11 !== first.at) return false;
  const prefix = ordinaryOwnerBefore(ops, first.at, s.object, base);
  if (!prefix || prefix.raw.index === base || prefix.miss.depth !== 0 || prefix.reject.depth !== 0) return false;
  const [get, value] = ops.slice(root.end, root.end + 2);
  const [cell, payload, overwrite] = ops.slice(first.at + 15, first.at + 18);
  const readsValue = (op: NeutralInstr | undefined) =>
    op?.op === "record.get" && op.type === s.propEntry && op.field === PROP_ENTRY_FIELD.value;
  if (
    get?.op !== "local.get" ||
    get.index !== root.use.save.index ||
    !readsValue(value) ||
    cell?.op !== "local.get" ||
    cell.index !== first.save.index ||
    !readsValue(payload) ||
    overwrite?.op !== "local.set" ||
    overwrite.index !== prefix.raw.index
  )
    return false;
  let privateOwner = true;
  walkInstructionDag([...ops.slice(first.at + 15, last.at), ...ops.slice(last.at + 15)], (op) => {
    if (op.op === "local.get" && op.index === base) privateOwner = false;
  });
  return privateOwner;
}

// The registered native dispatch returns -1 on either descriptor miss.
// Check the original prefix, including all arms of the truth tests. In
// particular never hoist a miss above a write or a call that can invoke JS.
const dispatchPrefix = new Set([
  "local.get",
  "local.set",
  "local.tee",
  "global.get",
  "record.get",
  "integer.unbox",
  "i32.const",
  "i32.and",
  "i32.eqz",
  "i32.ne",
  "i32.ge_u",
  "i32.gt_u",
  "i32.lt_s",
  "object.is",
  "object.as",
  "object.is_null",
  "object.non_null",
  "object.same",
  "value.from_object",
  "value.to_object",
  "br_if",
  "br",
  "if",
  "block",
]);
export function nestedCursorSites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  s: NativeReceiverSlots,
  plan: NestedReceiverPlan,
  ops: NeutralInstr[],
  keys: ReadonlyMap<number, number>,
  receiver: number,
  local: (type: ValType) => number,
  sentinel: number,
  root?: CursorRoot,
) {
  const match = directCallMatcher(mod);
  const fields = ["locations", "version"] as const;
  const mask = flags.accessor | flags.tombstone;
  const probes: { at: number; slot: number; key: number; save: Extract<NeutralInstr, { op: "local.set" }> }[] = [];
  if (keys.get(asciiTokenRegionOperand("options")) !== plan.root) return;
  let owner: number | undefined;
  for (let at = 0; at < ops.length && probes.length < fields.length; at++) {
    const base = ops[at],
      arg = ops[at + 2];
    if (
      base?.op !== "local.get" ||
      base.index === receiver ||
      ops[at + 1]?.op !== "object.non_null" ||
      arg?.op !== "local.get" ||
      arg.index !== asciiTokenRegionOperand(fields[probes.length]!) ||
      !match(ops[at + 3], s.findOwn)
    )
      continue;
    const key = keys.get(arg.index);
    const slot = key === undefined ? undefined : plan.fields.get(key);
    const use = descriptorUse(ops, at + 4, s.propEntry);
    if (
      key === undefined ||
      slot === undefined ||
      !use ||
      use.slow.some((o) => o.op === "br_if" && o.depth !== 1) ||
      use.check[1]?.op !== "i32.const" ||
      use.check[1].value !== mask ||
      use.check[3]?.op !== "i32.const" ||
      use.check[3].value !== 0 ||
      (owner !== undefined && owner !== base.index)
    )
      return;
    owner = base.index;
    probes.push({ at, slot, key, save: use.save });
  }
  if (probes.length !== 2 || owner === undefined) return;
  const first = probes[0]!,
    last = probes[1]!,
    base = owner;
  let safe = true;
  walkInstructionDag(ops.slice(0, last.at), (o) => {
    if (o.op === "call") {
      if (!match(o, s.findOwn) && (s.fieldTest === undefined || !match(o, s.fieldTest.truth))) safe = false;
    } else if (!dispatchPrefix.has(o.op)) safe = false;
  });
  walkInstructionDag(ops.slice(first.at, last.at), (o) => {
    if ((o.op === "local.tee" || o.op === "local.set") && o.index === base) safe = false;
  });
  if (!safe) return;
  const refill = appendNestedRefill(mod, s, plan, sentinel);
  const cells = probes.map(() => local(nullableRef(s.propEntry)));
  const load = (view: number, slot: number): NeutralInstr[] => [
    get(view),
    n(slot),
    { op: "sequence.get", type: receiverViewType(s) },
  ];
  const sites = new Map<number, (view: number) => NeutralInstr[]>();
  // Each private sibling is always a cell or the tombstone sentinel, even
  // on the shared miss vector. Retry a cold or retired binding once before
  // entering the JS path, which can itself retire the view on every call.
  const retried = local(i32);
  const bind = (view: number): NeutralInstr[] => [
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [
        get(base),
        { op: "object.non_null" },
        ...load(view, plan.marker),
        { op: "record.get", type: s.propEntry, field: PROP_ENTRY_FIELD.value },
        { op: "object.as", type: s.object, nullable: true },
        { op: "object.same" },
        { op: "i32.eqz" },
        ...probes.flatMap(({ slot }, i): NeutralInstr[] => [
          ...load(view, slot),
          tee(cells[i]!),
          { op: "record.get", type: s.propEntry, field: PROP_ENTRY_FIELD.flags },
        ]),
        { op: "i32.or" },
        n(mask),
        { op: "i32.and" },
        { op: "i32.or" },
        ifEmpty([
          get(retried),
          { op: "br_if", depth: 2 },
          get(view),
          get(base),
          { op: "call", funcIdx: refill },
          { op: "i32.eqz" },
          { op: "br_if", depth: 2 },
          n(1),
          set(retried),
          { op: "br", depth: 1 },
        ]),
      ],
    },
    get(cells[0]!),
    first.save,
  ];
  // The published view proves the current root identity, ordinary flags
  // and both data descriptors. Read their payloads at the original sites.
  const share =
    root &&
    root.key === plan.root &&
    s.fieldTest?.falseGlobal !== undefined &&
    cursorOwnerPrefix(ops, s, root, first, last, base);
  if (share) {
    const proof = reserveNestedProof(mod, s, plan);
    for (const { key } of probes) proof.live.add(key);
    sites.set(root.end, (view) => [
      ...proofHit(proof, view),
      ifEmpty(
        [...load(view, last.slot), set(cells[1]!), ...load(view, first.slot), first.save],
        oneBlockDeeper([...ops.slice(root.end, first.at), ...bind(view)]),
      ),
    ]);
  } else sites.set(first.at, bind);
  sites.set(last.at, () => [get(cells[1]!), last.save]);
  return { sites, refill, end: (at: number) => (at === last.at ? last : first).at + 15 };
}
