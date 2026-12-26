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
import { callersOf } from "../../../wasm/physical/body-contents.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { asciiTokenRegionOperand } from "../../../shared/contracts/ascii-token-region.js";
import { descriptorUse } from "./own-layout-read.js";
import { checkedMap } from "./literal-field-tests.js";
import { proofHit, type NestedProof } from "./nested-field-proof.js";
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

export function nestedReceiverCandidates(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  fused: number | undefined,
) {
  const groups = new Map<number, Map<number, number>>();
  const match = directCallMatcher(mod);
  function count(root: number, ops: NeutralInstr[], i: number) {
    const [save, load, key, third, call] = ops.slice(i + 4, i + 9);
    if (
      fused === undefined ||
      !match(ops[i + 3], fused) ||
      save?.op !== "local.set" ||
      load?.op !== "local.get" ||
      load.index !== save.index ||
      key?.op !== "global.get" ||
      !literalPropertyKey(mod.globals[key.index], slots.hashedString) ||
      third?.op !== "i32.const" ||
      !match(call, fused)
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
            const [save, load, key, cast] = ops.slice(read.end, read.end + 4);
            if (
              save?.op === "local.set" &&
              load?.op === "local.get" &&
              save.index === load.index &&
              save.index !== read.view &&
              key?.op === "global.get" &&
              plan.fields.has(key.index)
            ) {
              const typed = cast?.op === "object.as" && !cast.nullable && cast.type === s.hashedString;
              const end = read.end + (typed ? 5 : 4);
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
                const inline = predicate ? predicateBudget > 0 : slot === hotSlot && valueBudget > 0;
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
                const proof = inline && !predicate && read.cached !== read.view ? plan.proof : undefined;
                if (!proof) out.push(...original);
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
                  if (proof) {
                    proof.live.add(key.index);
                    out.push(...proofHit(proof, read.view), {
                      op: "if",
                      blockType: output,
                      then: [
                        ...loadSlot(read.view, plan.rootSlot),
                        value,
                        tee(read.cached),
                        save,
                        ...loadSlot(read.view, slot),
                        value,
                      ],
                      else: [...original, slow],
                    });
                  } else out.push(slow);
                } else out.push(...resume);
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
  const binds = callersOf(mod, new Set([binder]));
  for (const [i, fn] of mod.functions.entries()) {
    if (binds(fn.body)) functions[i] = rewriteFunction(fn);
  }
  return helpers.size ? { ...mod, functions, types } : mod;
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
) {
  const match = directCallMatcher(mod);
  const fields = ["locations", "version"] as const;
  const mask = flags.accessor | flags.tombstone;
  const probes: { at: number; slot: number; save: Extract<NeutralInstr, { op: "local.set" }> }[] = [];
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
    probes.push({ at, slot, save: use.save });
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
  sites.set(first.at, (view) => [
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
  ]);
  sites.set(last.at, () => [get(cells[1]!), last.save]);
  return { sites, refill };
}
