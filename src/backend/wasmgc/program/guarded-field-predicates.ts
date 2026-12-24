// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import {
  guardedBridge,
  remapReceiverLocals,
  type ReceiverPairTransfers,
  type passReceiverArguments,
} from "./receiver-arguments.js";
import { boundRead, extendValueWrapper, literalCodeUnits } from "./receiver-written-values.js";
import type { preparedGuardedCallHeat } from "./call-target-profile.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const anyref = { kind: "anyref" } as const;
const empty = { kind: "empty" } as const;
const ret: NeutralInstr = { op: "return" };
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const isNil: NeutralInstr = { op: "object.is_null" };
const i32 = { kind: "i32" } as const;
const local = (op: NeutralInstr | undefined) => (op?.op === "local.get" ? op.index : undefined);

type Module = PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots };
type Predicate = NonNullable<ReturnType<typeof matchPredicate>>;

/** A linked singleton getter reads only its seeded global in the ready state.
 * The original call remains in place for lazy initialization and failures. */
function isReadySingleton(mod: Module, index: number, state: number, sig: FuncTypeDef | undefined) {
  const fn = mod.functions[index];
  if (!fn || fn.locals.length || !sig || sig.params.length || sig.results.length !== 1) return false;
  const [g, ready, ne, slow, slot, nonnull, convert, ...rest] = fn.body;
  return (
    g?.op === "global.get" &&
    g.index === state &&
    ready?.op === "i32.const" &&
    ready.value === BUILTIN_REALM_INITIALIZED &&
    ne?.op === "i32.ne" &&
    slow?.op === "if" &&
    slow.blockType.kind === "empty" &&
    !slow.else?.length &&
    slot?.op === "global.get" &&
    nonnull?.op === "object.non_null" &&
    (!convert || convert.op === "value.from_object") &&
    !rest.length
  );
}

/** One non-null argument carries the data hit. A binder miss, changed method,
 * or realm not ready at the singleton read keeps the ordinary method entry. */
function forwardPredicateSubjects(
  mod: Module,
  slots: NativeReceiverSlots,
  binder: number,
  bridges: Bridges,
  predicates: ReadonlyMap<number, { plan: Predicate; hit: number }>,
  heat: ReturnType<typeof preparedGuardedCallHeat>,
  builtinIdentity?: number,
  pairTransfers?: ReceiverPairTransfers,
) {
  const sources = mod.invocationContext?.sourceMethods;
  if (!sources || !heat?.size || builtinIdentity === undefined) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const type = types[mod.functions[index]?.typeIdx ?? -1]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const byTag = new Map(sources.targets.map((source) => [physicalFunctionIndex(mod, source.handle), source.unitId]));
  const match = directCallMatcher(mod);
  const read = (ops: NeutralInstr[], start: number) => boundRead(ops, start, slots, (op) => match(op, binder));
  const entries = new Map<number, number>();
  const wrappers = new Map<number, number>();
  const suffix = "__predicate_subject";
  const extend = (sig: FuncTypeDef) => {
    const idx = indexPhysicalTypes(mod.types).entries.length;
    mod.types.push({ ...sig, params: [...sig.params, anyref] });
    return idx;
  };
  for (const { plan, hit } of predicates.values()) {
    const fn = mod.functions[hit]!;
    const actual = signature(hit);
    if (!actual) continue;
    const subject = actual.params.length - 1;
    const arm = fn.body[1];
    if (arm?.op !== "if" || arm.blockType.kind !== "empty") continue;
    const ops = arm.then;
    const source = plan.read;
    const alias = local(ops[0]) === source.receiver && ops[1]?.op === "local.set" ? ops[1].index : undefined;
    const lookup = read(ops, alias === undefined ? 0 : 2);
    if (!lookup || lookup.receiver !== source.receiver || lookup.view !== source.view) continue;
    const [save, left, builtin, compare, branch] = ops.slice(lookup.end);
    if (
      save?.op !== "local.set" ||
      local(left) !== save.index ||
      builtin?.op !== "call" ||
      !match(compare, builtinIdentity) ||
      branch?.op !== "if" ||
      !branch.else ||
      [lookup.cached, save.index, alias].includes(source.receiver) ||
      [lookup.cached, save.index, alias].includes(source.view) ||
      save.index === lookup.cached ||
      save.index === alias ||
      alias === lookup.cached
    )
      continue;
    const singleton = physicalFunctionIndex(mod, builtin.funcIdx);
    if (!isReadySingleton(mod, singleton, slots.state, signature(singleton))) continue;
    const slow = branch.else;
    const invoke = slow[3];
    if (
      slow.length !== 6 ||
      local(slow[0]) !== (alias ?? source.receiver) ||
      local(slow[1]) !== save.index ||
      local(slow[2]) !== source.view ||
      invoke?.op !== "call" ||
      slow[4]?.op !== "local.set" ||
      local(slow[5]) !== slow[4].index
    )
      continue;
    const wrapper = physicalFunctionIndex(mod, invoke.funcIdx);
    const bridge = bridges.get(wrapper);
    const bridgeFn = mod.functions[wrapper];
    const bridgeSig = signature(wrapper);
    const checked = bridgeFn?.body[0];
    if (
      !bridge ||
      bridgeSig?.params.length !== 3 ||
      bridgeFn?.locals.length ||
      checked?.op !== "block" ||
      !guardedBridge(checked, types) ||
      !match(checked.body[bridge.call], bridge.entry)
    )
      continue;
    const callee = mod.functions[bridge.entry]!;
    const calleeSig = signature(bridge.entry);
    const target = checked.body[7];
    const tag = target?.op === "i32.const" ? byTag.get(target.value) : undefined;
    const profile = invoke.callTargetProfile;
    const key = tag && profile && heat.get(profile.unitId)?.get(profile.value)?.get(tag)?.conditionalReadKey;
    const chars = literalCodeUnits(mod, source.key, slots.hashedString);
    if (!key || !chars || chars.length !== key.length || chars.some((code, i) => code !== key.charCodeAt(i))) continue;
    if (
      !calleeSig ||
      bridge.receiver !== calleeSig.params.length - 2 ||
      local(checked.body[bridge.call - 2]) !== 0 ||
      local(checked.body[bridge.call - 1]) !== 2
    )
      continue;
    const [flag, invert, test] = callee.body;
    if (
      flag?.op !== "local.get" ||
      calleeSig.params[flag.index]?.kind !== "i32" ||
      invert?.op !== "i32.eqz" ||
      test?.op !== "if"
    )
      continue;
    const first = read(test.then, 0);
    const arity = calleeSig.params.length;
    if (
      !first ||
      first.receiver !== bridge.receiver ||
      first.view !== arity - 1 ||
      first.key !== source.key ||
      first.slot !== source.slot ||
      first.cached < arity
    )
      continue;
    let targetEntry = entries.get(bridge.entry);
    if (targetEntry === undefined) {
      const body = remapReceiverLocals(callee.body, (i) => (i < arity ? i : i + 1));
      const cond = body[2] as typeof test;
      body[2] = {
        ...cond,
        then: [
          get(arity),
          isNil,
          {
            op: "if",
            blockType: { kind: "val", type: anyref },
            then: cond.then.slice(0, first.end),
            else: [get(arity), tee(first.cached + 1)],
          },
          ...cond.then.slice(first.end),
        ],
      };
      targetEntry = mod.functions.push({ ...callee, name: callee.name + suffix, typeIdx: extend(calleeSig), body }) - 1;
      entries.set(bridge.entry, targetEntry);
      pairTransfers?.inherit(bridge.entry, targetEntry);
      const fallback = call(targetEntry);
      pairTransfers?.forward(bridge.entry, fallback);
      mod.functions[bridge.entry] = {
        ...callee,
        locals: [],
        body: [...calleeSig.params.map((_, i) => get(i)), nil, fallback],
      };
    }
    let relay = wrappers.get(wrapper);
    if (relay === undefined) {
      const fn = extendValueWrapper(bridgeFn, bridgeSig, bridge.call, 1, extend(bridgeSig), targetEntry, suffix);
      relay = mod.functions.push(fn) - 1;
      wrappers.set(wrapper, relay);
      pairTransfers?.inherit(wrapper, relay);
      if (fn.body[0]?.op === "block") pairTransfers?.forward(relay, fn.body[0].body[bridge.call + 1]);
    }
    const redirected = { ...invoke, funcIdx: relay };
    pairTransfers?.redirect(invoke, redirected);
    const saved = actual.params.length + fn.locals.length;
    const ready = saved + 1;
    const then: NeutralInstr[] = [
      ...ops.slice(0, lookup.end + 1),
      { op: "global.get", index: slots.state } as const,
      n(BUILTIN_REALM_INITIALIZED),
      { op: "i32.eq" } as const,
      set(ready),
      left!,
      builtin,
      compare!,
      {
        ...branch,
        else: [
          ...slow.slice(0, 3),
          get(ready),
          get(lookup.cached),
          isNil,
          { op: "i32.eqz" } as const,
          { op: "i32.and" } as const,
          { op: "if", blockType: { kind: "val", type: anyref }, then: [get(saved)], else: [nil] },
          redirected,
          ...slow.slice(4),
        ],
      },
      ...ops.slice(lookup.end + 5),
    ];
    mod.functions[hit] = {
      ...fn,
      locals: [...fn.locals, { name: "predicateSubject", type: anyref }, { name: "predicateRealmReady", type: i32 }],
      body: [get(subject), set(saved), fn.body[0]!, { ...arm, then }, ...fn.body.slice(2)],
    };
  }
}

function returnsBit(body: readonly NeutralInstr[], bit: number) {
  const value = body[0];
  return (
    value?.op === "i32.const" &&
    value.value === bit &&
    body.at(-1)?.op === "return" &&
    (body.length === 2 || (body.length === 4 && body[1]?.op === "i32.eqz" && body[2]?.op === "i32.eqz"))
  );
}

export function matchPredicate(
  method: WasmFunction<NeutralInstr>,
  signature: FuncTypeDef,
  receiver: number,
  slots: NativeReceiverSlots,
  binder: (op: NeutralInstr | undefined) => boolean,
  identity: (op: NeutralInstr | undefined) => boolean,
) {
  if (signature.results.length !== 1 || signature.results[0]?.kind !== "i32") return;
  const read = boundRead(method.body, 0, slots, binder);
  const arity = signature.params.length;
  if (
    !read ||
    read.receiver !== receiver ||
    read.view !== arity - 1 ||
    method.locals[read.cached - arity]?.type.kind !== "anyref"
  )
    return;
  const [arg, compare, branch, ...tail] = method.body.slice(read.end);
  if (
    arg?.op !== "local.get" ||
    arg.index === receiver ||
    signature.params[arg.index]?.kind !== "anyref" ||
    !identity(compare) ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "empty" ||
    (!returnsBit(branch.then.slice(-2), 1) && !returnsBit(branch.then.slice(-4), 1)) ||
    (branch.else?.length
      ? !returnsBit(branch.else, 0) || tail.length !== 1 || tail[0]?.op !== "unreachable"
      : !returnsBit(tail, 0))
  )
    return;

  return { read, argument: arg.index, branch, tail };
}

type Bridges = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];

/** Keep the exact method-tag check and share the effectful hit. The wrapper
 * evaluates the same live read and comparison once, including a getter on a
 * cold or retired cell. The dynamic dispatcher still owns every tag miss. */
export function specializeGuardedFieldPredicates(
  mod: Module,
  slots: NativeReceiverSlots,
  binder: number,
  identity: number,
  bridges: Bridges,
  heat?: ReturnType<typeof preparedGuardedCallHeat>,
  builtinIdentity?: number,
  pairTransfers?: ReceiverPairTransfers,
) {
  const match = directCallMatcher(mod);
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (fn: WasmFunction<NeutralInstr>) => {
    const type = types[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const comparator = mod.functions[identity]!;
  if (comparator.locals.length || !bridges.size) return;
  const methods = new Map<
    number,
    { plan: NonNullable<ReturnType<typeof matchPredicate>>; hit: number; read: NeutralInstr[] }
  >();
  const sites: { original: number; wrapper: number; hit: number }[] = [];
  let nextType = types.length;

  for (const [wrapper, { entry, receiver, call: callAt }] of bridges) {
    const method = mod.functions[entry]!;
    const bridge = mod.functions[wrapper]!;
    const mSig = signature(method);
    const wSig = signature(bridge);
    const checked = bridge.body[0];
    const self = mSig?.params[0];
    if (
      !mSig ||
      !wSig ||
      self?.kind !== "ref_null" ||
      wSig.results.length !== 1 ||
      wSig.results[0]?.kind !== "i32" ||
      bridge.locals.length ||
      checked?.op !== "block" ||
      checked.body.length !== callAt + 2 ||
      checked.body.at(-1)?.op !== "return" ||
      !match(checked.body[callAt], entry)
    )
      continue;
    const operands = checked.body.slice(10, callAt);
    const [closure, cast, ...args] = operands;
    if (
      closure?.op !== "local.get" ||
      closure.index !== 1 ||
      cast?.op !== "object.as" ||
      cast.nullable ||
      cast.type !== self.typeIdx ||
      args.length !== mSig.params.length - 1 ||
      !args.every(
        (op): op is Extract<NeutralInstr, { op: "local.get" }> =>
          op.op === "local.get" && op.index < wSig.params.length,
      )
    )
      continue;
    const plan =
      methods.get(entry)?.plan ??
      matchPredicate(
        method,
        mSig,
        receiver,
        slots,
        (op) => match(op, binder),
        (op) => match(op, identity),
      );
    if (!plan) continue;
    const { read, argument, branch, tail } = plan;
    const arity = mSig.params.length;

    let hit = methods.get(entry);
    if (!hit) {
      const prefix = method.body.slice(0, read.end);
      const hitIndex = mod.functions.length;
      const typeIdx = nextType++;
      mod.types.push({ ...mSig, name: undefined, params: [...mSig.params, anyref] });
      // Keep the original label around the hit arm so existing branch depths
      // (including exception continuations) remain unchanged.
      const body = remapReceiverLocals([n(1), branch, ...tail], (local) =>
        local === read.cached ? arity : local < arity ? local : local + 1,
      );
      mod.functions.push({ ...method, name: method.name + "__field_hit", typeIdx, body, exported: false });
      pairTransfers?.inherit(entry, hitIndex);
      const fallback = call(hitIndex);
      pairTransfers?.forward(entry, fallback);
      const adapt = remapReceiverLocals(method.body.slice(0, read.end + 2), (local) =>
        local === read.cached ? arity : local,
      );
      mod.functions[entry] = {
        ...method,
        locals: [method.locals[read.cached - arity]!],
        body: [
          ...adapt,
          { ...branch, then: [...mSig.params.map((_, i) => get(i)), get(arity), fallback, ret] },
          ...tail,
        ],
      };
      hit = { plan, hit: hitIndex, read: prefix };
      methods.set(entry, hit);
    }

    const base = wSig.params.length;
    const scratch = base;
    const value = base + 1;
    const savedClosure = base + 2;
    const input = args.map((op) => op.index);
    const readBody = remapReceiverLocals(hit.read, (local) => (local === read.cached ? scratch : input[local - 1]!));
    const comparison = remapReceiverLocals(comparator.body, (local) => (local === 0 ? value : input[argument - 1]!));
    const invoke = call(hit.hit);
    pairTransfers?.forward(wrapper, invoke);
    mod.functions[wrapper] = {
      ...bridge,
      locals: [
        { name: "predicateCellValue", type: anyref },
        { name: "predicateRead", type: anyref },
        { name: "predicateClosure", type: self },
      ],
      body: [
        {
          ...checked,
          body: [
            ...checked.body.slice(0, 12),
            set(savedClosure),
            ...readBody,
            set(value),
            ...comparison,
            { op: "if", blockType: empty, then: [get(savedClosure), ...args, get(scratch), invoke, ret] },
            n(0),
            ret,
          ],
        },
        ...bridge.body.slice(1),
      ],
    };
    sites.push({ original: entry, wrapper, hit: hit.hit });
  }
  forwardPredicateSubjects(mod, slots, binder, bridges, methods, heat, builtinIdentity, pairTransfers);
  return sites;
}
