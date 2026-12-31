// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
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
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { reserveOwnDataRow, type RowRetirement } from "../startup/own-data-rows.js";
import type { NestedProof } from "./nested-field-proof.js";
import { sameObject } from "./receiver-paths.js";
import { checkedMap } from "./literal-field-tests.js";
import { descriptorValueStore, literalName, literalPropertyKey } from "./literal-property-key.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

interface Resources {
  slots: NativeReceiverSlots;
  proof?: NestedProof;
  readers: { predicate?: number; value?: number };
  fused: number;
  identity: number;
  undefinedGlobal: number;
  closure: number;
  owner: number;
  resolved: number;
  moduleBinder?: number;
  ownSetter?: number;
  flagRetirement?: RowRetirement;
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

// The three continuations will have different enclosing labels. Inspect a
// shared arm at its shallowest use so that no relative exit can be missed.
function localBranches(arms: NeutralInstr[][]) {
  const seen = new WeakSet<NeutralInstr[]>();
  const pending = arms.map((ops) => ({ ops, depth: 0 }));
  for (const { ops, depth } of pending) {
    if (seen.has(ops)) continue;
    seen.add(ops);
    for (const op of ops) {
      if (op.op === "try_table" || op.op === "br_table" || op.op === "rethrow" || ("depth" in op && op.depth >= depth))
        return false;
      walkChildren(op, (child) => pending.push({ ops: child, depth: depth + 1 }));
    }
  }
  return true;
}

const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: empty, body });

// A published batch owner is a non-null ordinary object. When the outer
// test is exactly that predicate, a match can enter the success continuation
// directly. Keep both error arms and evaluate the RHS only once.
function ordinaryAssignment(
  mod: PhysicalModuleStorage<NeutralInstr>,
  object: number,
  store: NeutralInstr[],
  write: { ops: NeutralInstr[]; start: number; receiver: number },
) {
  const [base, test, choice] = store;
  if (
    mod.imports.length ||
    !isGet(base, write.receiver) ||
    test?.op !== "call" ||
    !isIf(choice, "anyref") ||
    !choice.else ||
    choice.then !== write.ops ||
    write.start !== 0 ||
    !localBranches([choice.else, choice.then.slice(8)])
  )
    return;
  const fn = mod.functions[physicalFunctionIndex(mod, test.funcIdx)];
  if (!fn || fn.body.length !== 2 || !isGet(fn.body[0], 0)) return;
  const signature = indexPhysicalTypes(mod.types).entries[fn.typeIdx]?.definition;
  if (
    signature?.kind !== "func" ||
    signature.params.length !== 1 ||
    signature.params[0]?.kind !== "anyref" ||
    signature.results.length !== 1 ||
    signature.results[0]?.kind !== "i32"
  )
    return;
  const guard = fn.body[1];
  if (guard?.op !== "object.is" || guard.type !== object || guard.nullable) return;
  return { base: base!, test, other: choice.else };
}

/** Resolve a callback or a field assignment before the original predicate.
 * All failed probes resume at that predicate without altering source locals.
 * The callback, store and error continuations each have a single copy. */
export function specializeContextFields(
  mod: PhysicalModuleStorage<NeutralInstr>,
  callers: Iterable<number>,
  r: Resources,
) {
  const types = indexPhysicalTypes(mod.types).entries;
  const undef = mod.globals[r.undefinedGlobal];
  const s = r.slots;
  if (undef?.mutable !== false || undef.init.at(-1)?.op !== "record.new") return;
  for (const index of callers) {
    const fn = mod.functions[index]!;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    for (let i = 0; i < fn.body.length; i++) {
      const plan = matchContext(mod, fn.body, i, r);
      if (!plan) continue;
      const oldStore = plan.invoke.else!;
      if (!localBranches([plan.outer.then, plan.invoke.then, oldStore.slice(7)])) continue;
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
      const row = reserveOwnDataRow(
        mod,
        s.object,
        s.propEntry,
        [plan.first, plan.second, plan.third],
        r.flagRetirement,
      );
      const deliver = [get(callable), plan.scratch, plan.callback];
      const preflight = (direct?: typeof row): NeutralInstr => {
        // Keep only the checked row, never the payloads. Its three cells
        // still supply their current values at the original read sites.
        const source = direct ? local("contextRow", { kind: "ref_null", typeIdx: direct.type }) : table;
        const load = (field: number, key: number, out: number): NeutralInstr[] =>
          direct
            ? [
                get(source),
                recordGet(direct.type, direct.offset + field),
                ...(direct.retired === undefined
                  ? [set(entry), ...maskOwnDataEntryFlags(s.propEntry, entry), miss, get(entry)]
                  : []),
                recordGet(s.propEntry, PROP_ENTRY_FIELD.value),
                set(out),
              ]
            : read(key, out);
        const guard: NeutralInstr[] = direct
          ? [
              get(plan.token),
              objectIs(direct.type),
              zero,
              miss,
              globalGet(s.state),
              n(BUILTIN_REALM_INITIALIZED),
              { op: "i32.ne" },
              miss,
              get(plan.token),
              objectAs(direct.type),
              tee(source),
              recordGet(s.object, OBJECT_FIELD.flags),
              ...(direct.retired === undefined
                ? []
                : [get(source), recordGet(direct.type, direct.retired), { op: "i32.or" } as const]),
              miss,
            ]
          : [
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
            ];
        return {
          op: "block",
          blockType: empty,
          body: [
            ...guard,
            ...load(0, plan.first, first),
            // Short-circuit an absent condition before probing the module.
            // A plain data comparison can disprove the conjunction. An
            // unknown or equal pair requires the original predicate.
            block([
              ...sameObject(get(first), globalGet(r.undefinedGlobal)),
              miss,
              get(first),
              { op: "object.is_null" },
              miss,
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
              ...sameObject(get(plan.previous), get(moduleValue)),
              recheck,
            ]),
            ...load(1, plan.second, callable),
            // A null callback needs neither a closure test nor an undefined
            // comparison. Other primitives keep the original truthiness test.
            block([
              get(callable),
              { op: "object.is_null" },
              miss,
              get(callable),
              objectIs(r.closure),
              { op: "if", blockType: empty, then: [...deliver, { op: "br", depth: 4 }] },
              ...sameObject(get(callable), globalGet(r.undefinedGlobal)),
              zero,
              recheck,
            ]),
            ...load(2, plan.third, rhs),
            ...deliver,
            ...oldStore.slice(0, 2),
            get(rhs),
            oldStore[6]!,
            n(1),
            set(mode),
            { op: "br", depth: 1 },
          ],
        };
      };
      const proof = r.proof;
      const certified =
        r.ownSlot?.(plan.destination) === write.slot && proof?.store?.includeWrite(write.slot, index)
          ? proof.store
          : undefined;
      const assignment = oldStore.slice(7);
      const directStore = certified && ordinaryAssignment(mod, s.object, assignment, write);
      const checkedStore = (): NeutralInstr[] => {
        const ops = write.ops;
        const start = write.start;
        const receiver = write.receiver;
        // The batch ties a non-null receiver to its active view, not to
        // the value of the field. Read that view only after the identity
        // test. An inactive proof or a different receiver uses the original
        // setter with the already evaluated key and right hand side.
        const cell: NeutralInstr[] =
          certified && proof
            ? [
                get(receiver),
                objectIs(COMPARABLE_OBJECT),
                zero,
                miss,
                get(receiver),
                objectAs(COMPARABLE_OBJECT),
                globalGet(certified.owner),
                { op: "object.same" },
                zero,
                miss,
                globalGet(proof.active),
                n(write.slot),
                { op: "sequence.get", type: receiverViewType(s) },
              ]
            : [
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
              ];
        const hit: NeutralInstr[] = [
          get(mode),
          zero,
          miss,
          ...cell,
          get(plan.rhs),
          descriptorValueStore(mod, s, r.ownSlot?.(plan.destination) === write.slot ? plan.destination : undefined),
          n(1),
          { op: "br", depth: 1 },
        ];
        const slow = ops.slice(start, start + 8);
        if (directStore) {
          const { base, test, other } = directStore;
          slow.unshift(base, test, zero, { op: "if", blockType: empty, then: [...other, { op: "br", depth: 2 }] });
        }
        return [
          ...ops.slice(0, start),
          { op: "block", blockType: val(i32), body: [block(hit), ...slow] },
          ...ops.slice(start + 8),
        ];
      };
      const rewrite = (ops: NeutralInstr[]): NeutralInstr[] =>
        ops === write.ops ? checkedStore() : ops.map((op) => rewriteChildren(op, rewrite));
      const commit: NeutralInstr[] = directStore
        ? [{ op: "block", blockType: val(anyref), body: checkedStore() }, ...assignment.slice(3)]
        : rewrite(assignment);
      // When the startup row was reserved, a different receiver can go
      // straight to the original reads. Do not duplicate the three probes
      // and the module comparison in a second speculative hash-table arm.
      const store = block([
        preflight(row),
        ...fn.body.slice(i, i + 8),
        { op: "if", blockType: empty, then: [...plan.outer.then, { op: "br", depth: 3 }] },
        ...plan.outer.else!.slice(0, 9),
        { op: "br_if", depth: 1 },
        ...oldStore.slice(0, 7),
      ]);
      const callback = block([store, ...commit, { op: "br", depth: 1 }]);
      const body = [...fn.body.slice(0, i), block([callback, ...plan.invoke.then]), ...fn.body.slice(i + 9)];
      mod.functions[index] = { ...fn, body, locals };
      break;
    }
  }
}
