// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  i32If,
  localGet as get,
  localSet as set,
  localTee as tee,
  recordGet,
  globalGet,
  objectAs,
  objectIs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { buildExactObjectKeyMatch } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import {
  isLocalAccess,
  rewriteChildren,
  walkChildren,
  walkInstructionDag,
} from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { checkedMap } from "./literal-field-tests.js";
import { descriptorValueStore, literalName, literalPropertyKey } from "./literal-property-key.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

interface Resources {
  slots: NativeReceiverSlots;
  readers: { predicate?: number; value?: number };
  fused: number;
  identity: number;
  undefinedGlobal: number;
  closure: number;
  owner: number;
  resolved: number;
  moduleBinder?: number;
  ownSetter?: number;
  ownSlot?: (key: number) => number | undefined;
}
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const val = (type: ValType) => ({ kind: "val" as const, type });
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const recheck: NeutralInstr = { op: "br_if", depth: 1 };
const zero: NeutralInstr = { op: "i32.eqz" };
const isGet = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
const isIf = (
  op: NeutralInstr | undefined,
  kind: "empty" | "i32" | "anyref",
): op is Extract<NeutralInstr, { op: "if" }> =>
  op?.op === "if" &&
  (kind === "empty" ? op.blockType.kind === kind : op.blockType.kind === "val" && op.blockType.type.kind === kind);

function matchContext(mod: PhysicalModuleStorage<NeutralInstr>, body: NeutralInstr[], start: number, r: Resources) {
  const match = directCallMatcher(mod);
  const literal = (op: NeutralInstr | undefined): op is Extract<NeutralInstr, { op: "global.get" }> =>
    op?.op === "global.get" && literalPropertyKey(mod.globals[op.index], r.slots.hashedString);
  const checkedLiteral = (op: NeutralInstr | undefined, conversion: NeutralInstr | undefined) =>
    literal(op) && conversion?.op === "object.as" && !conversion.nullable && conversion.type === r.slots.hashedString;
  const [token, first, firstCast, diagnostic, predicate, save, reload, compare, outer] = body.slice(start, start + 9);
  if (
    token?.op !== "local.get" ||
    !literal(first) ||
    !checkedLiteral(first, firstCast) ||
    diagnostic?.op !== "i32.const" ||
    r.readers.predicate === undefined ||
    !match(predicate, r.readers.predicate) ||
    save?.op !== "local.set" ||
    !isGet(reload, save.index) ||
    !isIf(compare, "i32") ||
    compare.else?.length !== 1 ||
    !isGet(compare.else[0], save.index) ||
    !isIf(outer, "empty") ||
    !outer.else
  )
    return;
  const [root, rootSave, map, slot, cell, payload, cache, nil, bind, value, previous, cached, identity] = compare.then;
  if (
    compare.then.length !== 13 ||
    root?.op !== "global.get" ||
    rootSave?.op !== "local.set" ||
    map?.op !== "global.get" ||
    mod.globals[map.index]?.mutable !== false ||
    slot?.op !== "i32.const" ||
    cell?.op !== "sequence.get" ||
    cell.type !== r.slots.propMap ||
    payload?.op !== "record.get" ||
    payload.type !== r.slots.propEntry ||
    payload.field !== PROP_ENTRY_FIELD.value ||
    cache?.op !== "local.tee" ||
    nil?.op !== "object.is_null" ||
    !isIf(bind, "anyref") ||
    bind.else?.length !== 1 ||
    !isGet(bind.else[0], cache.index) ||
    bind.then.length !== 5 ||
    !isGet(bind.then[0], rootSave.index) ||
    !literal(bind.then[1]) ||
    bind.then[2]?.op !== "i32.const" ||
    bind.then[3]?.op !== "i32.const" ||
    bind.then[3].value !== slot.value ||
    r.moduleBinder === undefined ||
    !match(bind.then[4], r.moduleBinder) ||
    value?.op !== "local.set" ||
    previous?.op !== "local.get" ||
    !isGet(cached, value.index) ||
    !match(identity, r.identity)
  )
    return;

  const moduleVector = mod.globals[map.index]!;
  const moduleSize = moduleVector.init.at(-2);
  const moduleArray = moduleVector.init.at(-1);
  if (
    moduleVector.type.kind !== "ref" ||
    moduleVector.type.typeIdx !== r.slots.propMap ||
    moduleArray?.op !== "sequence.new" ||
    moduleArray.type !== r.slots.propMap ||
    moduleSize?.op !== "i32.const" ||
    slot.value < 0 ||
    slot.value >= moduleSize.value
  )
    return;

  // Skipping the original predicate may skip local writes. The retained
  // branches cannot observe the locals initialized by it.
  const predicateLocals = new Set([save.index, rootSave.index, cache.index, value.index]);
  if (predicateLocals.has(previous.index) || predicateLocals.has(token.index)) return;
  let escapes = false;
  walkInstructionDag([...body.slice(0, start), ...body.slice(start + 8)], (op) => {
    if (isLocalAccess(op) && predicateLocals.has(op.index)) escapes = true;
  });
  if (escapes) return;

  const [base, second, secondCast, message, reader, scratch, callback, input, truth, invoke] = outer.else;
  if (
    outer.else.length !== 10 ||
    !isGet(base, token.index) ||
    !literal(second) ||
    !checkedLiteral(second, secondCast) ||
    message?.op !== "i32.const" ||
    r.readers.value === undefined ||
    !match(reader, r.readers.value) ||
    scratch?.op !== "local.tee" ||
    callback?.op !== "local.set" ||
    scratch.index === token.index ||
    callback.index === token.index ||
    !isGet(input, scratch.index) ||
    !r.slots.fieldTest ||
    !match(truth, r.slots.fieldTest.truth) ||
    !isIf(invoke, "empty") ||
    !invoke.else
  )
    return;
  const [destination, saveKey, rhsBase, third, rhsMessage, rhsRead, rhs] = invoke.else;
  if (
    !literal(destination) ||
    saveKey?.op !== "local.set" ||
    !isGet(rhsBase, token.index) ||
    !literal(third) ||
    rhsMessage?.op !== "i32.const" ||
    !match(rhsRead, r.fused) ||
    rhs?.op !== "local.set" ||
    saveKey.index === token.index ||
    saveKey.index === rhs.index ||
    r.ownSetter === undefined
  )
    return;

  // Rewrite only an authenticated setter using the original evaluated operands.
  let write: { ops: NeutralInstr[]; start: number; receiver: number; slot: number } | undefined;
  let ambiguous = false;
  const seen = new WeakSet<NeutralInstr[]>();
  const findWrite = (ops: NeutralInstr[]) => {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (match(op, r.ownSetter!)) {
        const [owner, key, data, receiver, expected, conversion, ownSlot] = ops.slice(i - 7, i);
        if (
          write ||
          owner?.op !== "local.get" ||
          !isGet(key, saveKey.index) ||
          !isGet(data, rhs.index) ||
          !isGet(receiver, owner.index) ||
          expected?.op !== "global.get" ||
          expected.index !== destination.index ||
          !checkedLiteral(expected, conversion) ||
          ownSlot?.op !== "i32.const"
        )
          ambiguous = true;
        else write = { ops, start: i - 7, receiver: owner.index, slot: ownSlot.value };
      }
      walkChildren(op, findWrite);
    }
  };
  findWrite(invoke.else);
  if (!write || ambiguous || write.ops === invoke.else) return;
  walkInstructionDag(invoke.else.slice(7), (op) => {
    if (isLocalAccess(op) && op.op !== "local.get" && op.index === saveKey.index) ambiguous = true;
  });
  if (ambiguous) return;
  return {
    destination: destination.index,
    token: token.index,
    first: first.index,
    second: second.index,
    third: third.index,
    previous: previous.index,
    moduleMap: map.index,
    moduleSlot: slot.value,
    outer,
    invoke,
    scratch,
    callback,
    rhs: rhs.index,
    write,
  };
}

function contextFalsy(value: number, boolean: number, undefinedGlobal: number): NeutralInstr[] {
  return [
    get(value),
    { op: "object.is_null" },
    i32If(
      [n(1)],
      [
        get(value),
        objectIs(boolean),
        i32If(
          [get(value), objectAs(boolean), recordGet(boolean, 0), zero],
          [
            get(value),
            objectIs(COMPARABLE_OBJECT),
            i32If(
              [
                get(value),
                objectAs(COMPARABLE_OBJECT),
                globalGet(undefinedGlobal),
                objectAs(COMPARABLE_OBJECT),
                { op: "object.same" },
              ],
              [n(0)],
            ),
          ],
        ),
      ],
    ),
  ];
}

/** Probe the table before the original predicate. Misses execute the old
 * region untouched. Both routes continue through the same callback arm. */
export function specializeContextFields(
  mod: PhysicalModuleStorage<NeutralInstr>,
  callers: Iterable<number>,
  r: Resources,
) {
  const types = indexPhysicalTypes(mod.types).entries;
  const undef = mod.globals[r.undefinedGlobal];
  const s = r.slots;
  const boolean = s.fieldTest?.boolean;
  if (boolean === undefined || undef?.mutable !== false || undef.init.at(-1)?.op !== "record.new") return;
  for (const index of callers) {
    const fn = mod.functions[index]!;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    for (let i = 0; i < fn.body.length; i++) {
      const plan = matchContext(mod, fn.body, i, r);
      if (!plan) continue;
      const locals = [...fn.locals];
      const local = (name: string, type: ValType) => sig.params.length + locals.push({ name, type }) - 1;
      const mode = local("contextFieldMode", i32);
      const table = local("contextFields", { kind: "ref_null", typeIdx: s.propMap });
      const view = local("contextReceiverFields", { kind: "ref_null", typeIdx: receiverViewType(s) });
      const entry = local("contextEntry", { kind: "ref_null", typeIdx: s.propEntry });
      const key = local("contextKey", { kind: "ref_null", typeIdx: s.hashedString });
      const mask = local("contextMask", i32);
      const first = local("contextCondition", anyref);
      const callable = local("contextCallback", anyref);
      const rhs = local("contextData", anyref);
      const moduleValue = local("contextModuleValue", anyref);
      // Only the literal hash is constant. The current mask selects a candidate
      // and the live descriptor and exact key still determine whether it hits.
      const hashFor = (literal: number): NeutralInstr[] => {
        const name = literalName(mod.globals[literal], s);
        return name === undefined
          ? [get(key), recordGet(s.hashedString, HASHED_STRING_HASH_FIELD)]
          : [n(nativeStringLiteralHash(name))];
      };
      const read = (literal: number, destination: number): NeutralInstr[] => [
        globalGet(literal),
        objectAs(s.hashedString),
        set(key),
        get(table),
        ...hashFor(literal),
        get(mask),
        { op: "i32.and" },
        { op: "sequence.get", type: s.propMap },
        tee(entry),
        { op: "object.is_null" },
        miss,
        ...maskOwnDataEntryFlags(s.propEntry, entry),
        miss,
        ...buildExactObjectKeyMatch(s.propEntry, entry, key),
        zero,
        miss,
        get(entry),
        recordGet(s.propEntry, PROP_ENTRY_FIELD.value),
        set(destination),
      ];
      const { write } = plan;
      const preflight: NeutralInstr = {
        op: "block",
        blockType: empty,
        body: [
          ...checkedMap(s, plan.token, table, true),
          get(table),
          { op: "sequence.length" },
          tee(mask),
          zero,
          miss,
          get(mask),
          n(1),
          { op: "i32.sub" },
          set(mask),
          ...read(plan.first, first),
          ...contextFalsy(first, boolean, r.undefinedGlobal),
          zero,
          {
            op: "if",
            blockType: empty,
            then: [
              globalGet(plan.moduleMap),
              n(plan.moduleSlot),
              { op: "sequence.get", type: s.propMap },
              tee(entry),
              { op: "object.is_null" },
              recheck,
              get(entry),
              recordGet(s.propEntry, PROP_ENTRY_FIELD.value),
              tee(moduleValue),
              objectIs(s.object),
              zero,
              recheck,
              get(plan.previous),
              objectIs(s.object),
              zero,
              recheck,
              get(moduleValue),
              objectAs(s.object),
              get(plan.previous),
              objectAs(s.object),
              { op: "object.same" },
              recheck,
            ],
          },
          ...read(plan.second, callable),
          get(callable),
          objectIs(r.closure),
          { op: "if", blockType: empty, then: [n(1), set(mode), { op: "br", depth: 1 }] },
          ...contextFalsy(callable, boolean, r.undefinedGlobal),
          zero,
          miss,
          ...read(plan.third, rhs),
          n(2),
          set(mode),
        ],
      };

      const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
        if (ops !== write.ops) return ops.map((op) => rewriteChildren(op, rewrite));
        const start = write.start;
        const receiver = write.receiver;
        const hit: NeutralInstr[] = [
          get(mode),
          n(2),
          { op: "i32.ne" },
          miss,
          get(receiver),
          objectIs(r.owner),
          zero,
          miss,
          globalGet(s.state),
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(receiver),
          objectAs(r.owner),
          recordGet(s.object, OBJECT_FIELD.flags),
          miss,
          get(receiver),
          objectAs(r.owner),
          recordGet(r.owner, r.resolved),
          tee(view),
          { op: "object.is_null" },
          miss,
          get(view),
          n(write.slot),
          { op: "sequence.get", type: receiverViewType(s) },
          tee(entry),
          { op: "object.is_null" },
          miss,
          ...maskOwnDataEntryFlags(s.propEntry, entry, true),
          n(flags.writable),
          { op: "i32.ne" },
          miss,
          get(entry),
          get(plan.rhs),
          descriptorValueStore(mod, s, r.ownSlot?.(plan.destination) === write.slot ? plan.destination : undefined),
          n(1),
          { op: "br", depth: 1 },
        ];
        return [
          ...ops.slice(0, start),
          {
            op: "block",
            blockType: val(i32),
            body: [{ op: "block", blockType: empty, body: hit }, ...ops.slice(start, start + 8)],
          },
          ...ops.slice(start + 8),
        ];
      };
      const oldStore = plan.invoke.else!;
      const store: NeutralInstr[] = [
        ...oldStore.slice(0, 2),
        get(mode),
        { op: "if", blockType: val(anyref), then: [get(rhs)], else: oldStore.slice(2, 6) },
        oldStore[6]!,
        ...oldStore.slice(7).map((op) => rewriteChildren(op, rewrite)),
      ];
      const deliver: NeutralInstr[] = [get(callable), plan.scratch, plan.callback, get(mode), n(1), { op: "i32.eq" }];
      const alternative = [get(mode), i32If(deliver, plan.outer.else!.slice(0, 9)), { ...plan.invoke, else: store }];
      const body = [
        ...fn.body.slice(0, i),
        preflight,
        get(mode),
        i32If([n(0)], fn.body.slice(i, i + 8)),
        { ...plan.outer, else: alternative },
        ...fn.body.slice(i + 9),
      ];
      mod.functions[index] = { ...fn, body, locals };
      break;
    }
  }
}
