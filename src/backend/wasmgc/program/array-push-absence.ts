// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  globalGet,
  globalSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { addPrototypeRetirement } from "./compact-record-parents.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const eq: NeutralInstr = { op: "object.same" };
const isNull: NeutralInstr = { op: "object.is_null" };
const eqz: NeutralInstr = { op: "i32.eqz" };
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });

/** Match the exact ArrayPush prefix: the canonical index key and both live
 * links, ending at Object.prototype's null prototype. Only own probes move. */
function pushPrefix(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  push: NonNullable<NativeReceiverSlots["arrayPush"]>,
  ops: NeutralInstr[],
) {
  const calls = directCallMatcher(mod);
  const field = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: slots.object, field: fieldIdx });
  const parent = (binding: number): NeutralInstr[] => [globalGet(binding), { op: "object.as", type: slots.object }];
  const link = (receiver: number, binding: number, scratch: number): NeutralInstr[] => [
    get(receiver),
    field(OBJECT_FIELD.proto),
    ...parent(binding),
    { op: "local.tee", index: scratch },
    eq,
    eqz,
    miss,
  ];
  const ownAbsent = (object: NeutralInstr[], key: number, fail: NeutralInstr): NeutralInstr[] => [
    ...object,
    get(key),
    call(slots.findOwn),
    isNull,
    eqz,
    fail,
  ];
  for (let i = 1; i < ops.length; i++) {
    if (!calls(ops[i], push.indexKey)) continue;
    const length = ops[i - 1],
      save = ops[i + 1],
      receiver = ops[i + 2],
      prototype = ops[i + 6];
    if (
      length?.op !== "local.get" ||
      save?.op !== "local.set" ||
      receiver?.op !== "local.get" ||
      prototype?.op !== "local.tee" ||
      new Set([length.index, save.index, receiver.index, prototype.index]).size !== 4
    )
      return;
    const first = link(receiver.index, push.arrayPrototype, prototype.index);
    const second = link(prototype.index, push.objectPrototype, prototype.index);
    const root = [get(prototype.index), field(OBJECT_FIELD.proto), isNull, eqz, miss];
    const current = [get(prototype.index), { op: "object.non_null" } as const];
    const expected = [
      ...first,
      ...ownAbsent(current, save.index, miss),
      ...second,
      ...ownAbsent(current, save.index, miss),
      ...root,
    ];
    if (
      !expected.every((op, offset) => {
        const actual = ops[i + 2 + offset];
        return op.op === "call"
          ? calls(actual, op.funcIdx)
          : actual &&
              // Without it a nullable cast would pass for the cast of the template.
              !("nullable" in actual) &&
              Object.entries(op).every(([key, value]) => Reflect.get(actual, key) === value);
      })
    )
      return;
    const bail: NeutralInstr = { op: "br_if", depth: 1 };
    return {
      receiver: receiver.index,
      indexKey: save.index,
      start: i + 2,
      end: i + 2 + expected.length,
      length,
      links: [...first, ...second, ...root],
      absences: [...ownAbsent(parent(push.arrayPrototype), save.index, bail), ...ownAbsent(current, save.index, bail)],
      normalParents: [
        ...parent(push.arrayPrototype),
        field(OBJECT_FIELD.flags),
        n(flags.arrayExotic | BUILTIN_IDENTITY_ONLY_FLAG),
        { op: "i32.and" } as const,
        n(flags.arrayExotic),
        { op: "i32.eq" } as const,
        get(prototype.index),
        field(OBJECT_FIELD.flags),
        n(flags.nullPrototype | BUILTIN_IDENTITY_ONLY_FLAG),
        { op: "i32.and" } as const,
        n(flags.nullPrototype),
        { op: "i32.eq" } as const,
        { op: "i32.and" } as const,
      ],
    };
  }
}

type PushProof = NonNullable<NativeReceiverSlots["arrayProof"]>;

/** Both push paths check the live links. Only the ordinary path already has
 * a key. Packed arrays can defer creating it until a real probe is needed.
 * The matched sequences are flat. Emit fresh instructions for each path. */
export function checkArrayPushIndex(proof: PushProof, index: () => NeutralInstr[], lazyKey?: number): NeutralInstr[] {
  const { frontier, links, absences, normalParents } = proof;
  const copy = (ops: readonly NeutralInstr[]) => ops.map((op) => ({ ...op }));
  return [
    ...copy(links),
    ...index(),
    globalGet(frontier),
    { op: "i32.ge_u" },
    ifEmpty([
      ...(lazyKey === undefined ? [] : [...index(), call(lazyKey), set(proof.indexKey)]),
      ...copy(absences),
      ...index(),
      globalGet(frontier),
      { op: "i32.eq" },
      ifEmpty([...copy(normalParents), ifEmpty([...index(), n(1), { op: "i32.add" }, globalSet(frontier)])]),
    ]),
  ];
}

/** Cache a contiguous run of checked missing indices on this realm's two
 * intrinsic prototypes. A gap never extends the proof. Only native structural
 * writer coverage permits the cache, and each push still checks both links. */
export function installArrayPushAbsence(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  retireParents: number,
  children: (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
): NativeReceiverSlots["arrayProof"] {
  const push = slots.arrayPush;
  if (!push || mod.imports.length) return;
  const bindings = [push.arrayPrototype, push.objectPrototype];
  if (new Set(bindings).size !== bindings.length || bindings.some((index) => !mod.globals[index])) return;
  if (mod.exports.some(({ desc }) => desc.kind === "global" && bindings.includes(desc.index))) return;
  let privateBindings = true;
  for (const [i, fn] of mod.functions.entries()) {
    if (i === slots.initialize) continue;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "global.set" && bindings.includes(op.index)) privateBindings = false;
    });
  }
  if (!privateBindings) return;
  const fn = mod.functions[push.function]!;
  const block = fn.body[0];
  if (block?.op !== "block" || block.blockType.kind !== "empty") return;
  const plan = pushPrefix(mod, slots, push, block.body);
  if (!plan) return;
  const frontier = mod.globals.length;
  mod.globals.push({ name: "arrayPushAbsentEnd", type: { kind: "i32" }, mutable: true, init: [n(0)] });
  const { receiver, indexKey, links, absences, normalParents } = plan;
  const proof = { frontier, receiver, indexKey, links, absences, normalParents };
  const check = checkArrayPushIndex(proof, () => [get(plan.length.index)]);
  mod.functions[push.function] = {
    ...fn,
    body: [
      {
        ...block,
        body: [...block.body.slice(0, plan.start), ...check, ...block.body.slice(plan.end)],
      },
      ...fn.body.slice(1),
    ],
  };
  // Only an initialized pair can give a nonzero frontier. In that case the
  // private globals have passed the original native object casts.
  addPrototypeRetirement(
    mod.functions,
    slots,
    retireParents,
    [
      globalGet(frontier),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          ...bindings.flatMap((binding): NeutralInstr[] => [
            get(0),
            globalGet(binding),
            { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
            eq,
          ]),
          { op: "i32.or" },
        ],
        else: [n(0)],
      },
    ],
    [n(0), globalSet(frontier)],
    children,
    bindings,
  );
  return proof;
}
