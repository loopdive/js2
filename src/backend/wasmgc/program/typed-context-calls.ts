// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { buildClosureMethodCallBody } from "../../../runtime/wasmgc/values/closure-invocation-bodies.js";
import { i32Const as n, localGet as get, localTee as tee } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { isLocalAccess, rewriteChildren, walkInstructionDag, withBody } from "../../../wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, NO_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots, StructTypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

import {
  CLOSURE_ARITY_FIELD_IDX,
  CLOSURE_BAG_FIELD_IDX,
  CLOSURE_FUNC_FIELD_IDX,
} from "../../../runtime/wasmgc/values/closure-layouts.js";
import { canonicalTypes, subtypesOf } from "./canonical-gc-types.js";
import { privateMethodTag } from "./guarded-prototype-methods.js";
import type { CallTargetPlan } from "./call-target-profile.js";
import type { ProfiledReceiverCalls } from "./receiver-arguments.js";
import { rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";

const ALLOCATIONS = seek(["record.new"]);
const ALLOCATIONS_AND_CALLS = seek(["record.new", "call"]);

const isGet = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const result = { kind: "val", type: anyref } as const;

function signature(types: ReturnType<typeof indexPhysicalTypes>["entries"], type: number) {
  const def = types[type]?.definition;
  return def?.kind === "sub" ? def.type : def;
}

/**
 * Select a leading native arm that passes the original receiver and one
 * argument through the lifted ABI. An earlier arm may share the same call.
 * The dispatcher stays responsible for all other closure and builtin shapes.
 */
export function planTypedContextCall(
  mod: PhysicalModuleStorage<NeutralInstr>,
  dispatcher: number,
  undefinedGlobal: number,
) {
  const fn = mod.functions[dispatcher];
  if (!fn) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const sig = signature(types, fn.typeIdx);
  if (
    sig?.kind !== "func" ||
    sig.params.length !== 3 ||
    sig.params.some((p) => p.kind !== "anyref") ||
    sig.results.length !== 1 ||
    sig.results[0]?.kind !== "anyref" ||
    mod.globals[undefinedGlobal]?.mutable !== false
  )
    return;
  const [receiver, saveReceiver, missing, saveMissing, count, saveCount, callee, saveCallee, base, test, extract] =
    fn.body;
  // This is the exclusively local prologue after invocation-context lifting.
  if (
    !isGet(receiver, 0) ||
    saveReceiver?.op !== "local.set" ||
    missing?.op !== "global.get" ||
    missing.index !== undefinedGlobal ||
    saveMissing?.op !== "local.set" ||
    count?.op !== "i32.const" ||
    count.value !== 1 ||
    saveCount?.op !== "local.set" ||
    !isGet(callee, 1) ||
    saveCallee?.op !== "local.set" ||
    !isGet(base, saveCallee.index) ||
    test?.op !== "object.is" ||
    extract?.op !== "if" ||
    extract.blockType.kind !== "empty" ||
    extract.then.length !== 4 ||
    extract.else?.length
  )
    return;
  const [closure, cast, code, saveCode] = extract.then;
  const carrier = test.type;
  if (
    !isGet(closure, saveCallee.index) ||
    cast?.op !== "object.as" ||
    cast.nullable ||
    cast.type !== carrier ||
    code?.op !== "record.get" ||
    code.type !== carrier ||
    saveCode?.op !== "local.set"
  )
    return;
  const def = signature(types, carrier);
  const field = def?.kind === "struct" ? def.fields[code.field] : undefined;
  if (field?.mutable !== false || field.type.kind !== "funcref") return;
  const inputs = new Set([0, 1, 2, saveReceiver.index, saveCallee.index, saveCode.index]);
  if (
    inputs.size !== 6 ||
    inputs.has(saveMissing.index) ||
    inputs.has(saveCount.index) ||
    saveMissing.index === saveCount.index
  )
    return;

  const arm = (ops: NeutralInstr[]) => {
    const match = dispatchArm(ops, saveCallee.index, saveCode.index);
    if (!match) return;
    const { allocation = carrier, type, branch: select } = match;
    const callable = signature(types, type);
    if (callable?.kind !== "func" || callable.params.length !== 3 || callable.results.length !== 1) return;
    const [self, arg, context] = callable.params;
    if (
      (self?.kind !== "ref" && self?.kind !== "ref_null") ||
      self.typeIdx !== carrier ||
      arg?.kind !== "anyref" ||
      context?.kind !== "anyref" ||
      callable.results[0]?.kind !== "anyref"
    )
      return;
    const [selfArg, selfCast, argument, codeArg, codeCast, stash, thisArg, restore, invoke] = select.then.slice(-9);
    if (
      !isGet(selfArg, saveCallee.index) ||
      selfCast?.op !== "object.as" ||
      selfCast.nullable ||
      selfCast.type !== carrier ||
      !isGet(argument, 2) ||
      !isGet(codeArg, saveCode.index) ||
      codeCast?.op !== "object.as" ||
      codeCast.nullable ||
      codeCast.type !== type ||
      stash?.op !== "local.set" ||
      inputs.has(stash.index) ||
      !isGet(thisArg, saveReceiver.index) ||
      !isGet(restore, stash.index) ||
      invoke?.op !== "function.call" ||
      invoke.type !== type
    )
      return;
    let pure = true;
    walkInstructionDag(select.then.slice(0, -9), (op) => {
      switch (op.op) {
        case "local.get":
        case "i32.const":
        case "i32.ge_s":
        case "i32.lt_s":
        case "object.null":
        case "if":
          break;
        case "local.set":
          if (inputs.has(op.index)) pure = false;
          break;
        default:
          pure = false;
      }
    });
    if (pure) return { carrier: allocation, type, next: select.else };
  };
  const first = arm(fn.body.slice(11));
  if (!first) return;
  const broad = first.carrier === carrier ? first : first.next && arm(first.next);
  if (broad?.carrier === carrier && broad.type === first.type)
    return {
      carrier,
      code,
      type: broad.type,
      dispatcher,
      receiver: saveReceiver.index,
      callee: saveCallee.index,
      codeLocal: saveCode.index,
      count: saveCount.index,
    };
}

const constI32 = (op: NeutralInstr | undefined, value: number) => op?.op === "i32.const" && op.value === value;
type TypedPlan = NonNullable<ReturnType<typeof planTypedContextCall>>;

// A projected dispatcher tests the immutable code pointer alone. The six-instruction
// form additionally checks the allocation. Preserve which of the two supplied the proof.
function dispatchArm(ops: NeutralInstr[], callee: number, target: number) {
  let allocation: number | undefined;
  if (ops.length === 6) {
    const [arg, test, , , both] = ops;
    if (!isGet(arg, callee) || test?.op !== "object.is" || both?.op !== "i32.and") return;
    allocation = test.type;
  } else if (ops.length !== 3) return;
  const [code, test, branch] = ops.length === 3 ? ops : [ops[2], ops[3], ops[5]];
  if (
    !isGet(code, target) ||
    test?.op !== "object.is" ||
    test.nullable ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "val" ||
    branch.blockType.type.kind !== "anyref"
  )
    return;
  return { allocation, type: test.type, branch };
}

/** Authenticate the actual generic dispatcher arm that packages one extra
 * argument for a plain, zero-formal closure after invocation-context lifting. */
function zeroFormalArm(mod: PhysicalModuleStorage<NeutralInstr>, plan: TypedPlan) {
  const types = indexPhysicalTypes(mod.types).entries;
  const earlier: number[] = [];
  let ops: NeutralInstr[] | undefined = mod.functions[plan.dispatcher]!.body.slice(11);
  while (ops) {
    const arm = dispatchArm(ops, plan.callee, plan.codeLocal);
    if (!arm) return;
    const { type, branch, allocation } = arm;
    const sig = types[type]?.definition;
    if (sig?.kind !== "func") return;
    const self = sig.params[0];
    if (
      sig.params.length === 4 &&
      (self?.kind === "ref" || self?.kind === "ref_null") &&
      self.typeIdx === plan.carrier &&
      sig.params[1]?.kind === "anyref" &&
      sig.params[2]?.kind === "i32" &&
      sig.params[3]?.kind === "anyref" &&
      sig.results.length === 1 &&
      sig.results[0]?.kind === "anyref" &&
      preservesZeroFormalCall(branch.then, plan, type)
    ) {
      if (plan.code.field !== CLOSURE_FUNC_FIELD_IDX) return;
      // A tagged target proves its own identity. It needs the dispatch signature
      // even when all plain allocations have already been tagged for profiling.
      const plain = argumentFreeMarker(mod, types, plan.carrier, type, allocation);
      const ids = canonicalTypes(plain ? [...mod.types, plain.marker] : mod.types, new Map(), { id: 0 });
      if (earlier.some((prior) => ids[prior] === ids[type])) return;
      const index = types.length;
      const marker = plain && ids.indexOf(ids[index]!) === index ? { ...plain, index, type } : undefined;
      return { type, allocation, marker };
    }
    earlier.push(type);
    ops = branch.else;
  }
}

function argumentFreeMarker(
  mod: PhysicalModuleStorage<NeutralInstr>,
  types: ReturnType<typeof indexPhysicalTypes>["entries"],
  root: number,
  type: number,
  allocation: number | undefined,
) {
  const sites = argumentFreeAllocations(mod, type, allocation);
  if (!sites) return;
  const carrier = types[sites.type]?.definition;
  if (carrier?.kind !== "struct" || carrier.superTypeIdx !== root || carrier.final || carrier.fields.length !== 3)
    return;
  const field = carrier.fields[CLOSURE_FUNC_FIELD_IDX];
  const arity = carrier.fields[CLOSURE_ARITY_FIELD_IDX];
  const bag = carrier.fields[CLOSURE_BAG_FIELD_IDX];
  if (
    field?.mutable !== false ||
    field.type.kind !== "funcref" ||
    arity?.mutable !== false ||
    arity.type.kind !== "i32" ||
    bag?.mutable !== true ||
    bag.type.kind !== "anyref"
  )
    return;
  const marker: StructTypeDef = {
    ...carrier,
    fields: [{ ...field, type: { kind: "ref", typeIdx: type } }, arity, bag],
    superTypeIdx: sites.type,
    final: true,
  };
  return { marker, sites };
}

function preservesZeroFormalCall(ops: NeutralInstr[], p: TypedPlan, type: number): boolean {
  if (ops.length !== 20) return false;
  const [
    count,
    zero,
    nonnegative,
    clamp,
    storeCount,
    one,
    argument,
    array,
    vector,
    storeVector,
    self,
    selfCast,
    code,
    cast,
    save,
    receiver,
    argc,
    extras,
    reload,
    invoke,
  ] = ops;
  if (
    !isGet(count, p.count) ||
    !constI32(zero, 0) ||
    nonnegative?.op !== "i32.ge_s" ||
    clamp?.op !== "if" ||
    clamp.blockType.kind !== "val" ||
    clamp.blockType.type.kind !== "i32" ||
    storeCount?.op !== "local.set" ||
    storeCount.index !== p.count ||
    !constI32(one, 1) ||
    !isGet(argument, 2) ||
    array?.op !== "sequence.new_fixed" ||
    array.length !== 1 ||
    vector?.op !== "record.new" ||
    storeVector?.op !== "local.set" ||
    !isGet(self, p.callee) ||
    selfCast?.op !== "object.as" ||
    selfCast.nullable ||
    selfCast.type !== p.carrier ||
    !isGet(code, p.codeLocal) ||
    cast?.op !== "object.as" ||
    cast.nullable ||
    cast.type !== type ||
    save?.op !== "local.set" ||
    !isGet(receiver, p.receiver) ||
    !isGet(argc, p.count) ||
    !isGet(extras, storeVector.index) ||
    !isGet(reload, save.index) ||
    invoke?.op !== "function.call" ||
    invoke.type !== type
  )
    return false;
  const reserved = new Set([0, 1, 2, p.count, p.callee, p.codeLocal, p.receiver]);
  if (reserved.has(storeVector.index) || reserved.has(save.index) || storeVector.index === save.index) return false;
  const [read, cap, less, choice] = clamp.then;
  return (
    clamp.then.length === 4 &&
    isGet(read, p.count) &&
    constI32(cap, 0) &&
    less?.op === "i32.lt_s" &&
    choice?.op === "if" &&
    choice.blockType.kind === "val" &&
    choice.blockType.type.kind === "i32" &&
    choice.then.length === 1 &&
    isGet(choice.then[0], p.count) &&
    choice.else?.length === 1 &&
    constI32(choice.else[0], 0) &&
    clamp.else?.length === 1 &&
    constI32(clamp.else[0], 0)
  );
}

function readsExtraArguments(body: NeutralInstr[]): boolean {
  let used = false;
  walkInstructionDag(body, (op) => {
    if (isLocalAccess(op) && (op.index === 2 || op.index === 3)) used = true;
  });
  return used;
}

function argumentFreeAllocations(
  mod: PhysicalModuleStorage<NeutralInstr>,
  signature: number,
  carrier: number | undefined,
) {
  const eligible = new Set<number>();
  for (const [i, fn] of mod.functions.entries()) {
    if (fn.typeIdx !== signature) continue;
    if (!readsExtraArguments(fn.body)) eligible.add(i);
  }
  const matches = (ops: NeutralInstr[], i: number): boolean => {
    const op = ops[i];
    if (op?.op !== "record.new" || (carrier !== undefined && op.type !== carrier) || i < 3) return false;
    const [code, arity, bag] = ops.slice(i - 3, i);
    return (
      code?.op === "function.value" &&
      eligible.has(physicalFunctionIndex(mod, code.function)) &&
      constI32(arity, 0) &&
      bag?.op === "object.null" &&
      (bag.type === COMPARABLE_OBJECT || bag.type === NO_OBJECT)
    );
  };
  // Once the carrier check is gone, recover the parent from the actual fresh
  // allocations. Never merge distinct parents just because their code types agree.
  const parents = new Set<number>();
  const owners = new Set<number>();
  if (eligible.size) {
    for (const [i, fn] of mod.functions.entries()) {
      for (const row of rowsOf(fn.body, ALLOCATIONS)) {
        const { ops, i: at, op } = siteAt(row);
        if (op.op === "record.new" && matches(ops, at)) {
          parents.add(op.type);
          owners.add(i);
        }
      }
    }
  }
  if (parents.size !== 1) return;
  const [type] = parents;
  return { type: type!, owners, matches };
}

/** Reuse the already evaluated call operands only on the builtin identity hit. */
export function specializeTypedContextCalls(
  mod: PhysicalModuleStorage<NeutralInstr>,
  resources: NonNullable<InvocationContextSlots["sourceMethods"]>,
  builtinIdentity: number,
  callers: Iterable<number>,
  profile?: CallTargetPlan,
  layouts?: ProfiledReceiverCalls,
) {
  const registered = resources.dispatchers.find((entry) => entry.arity === 1);
  if (!registered) return;
  const dispatcher = physicalFunctionIndex(mod, registered.handle);
  const plan = planTypedContextCall(mod, dispatcher, resources.undefinedGlobal);
  if (!plan) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const match = directCallMatcher(mod);
  const zero = mod.imports.length ? undefined : zeroFormalArm(mod, plan);
  const argless = zero?.marker;
  const originalCallers = new Set(callers);
  const selectedCallers = new Set(originalCallers);
  const profileTargets = new Map<
    string,
    {
      tag: NonNullable<ReturnType<typeof privateMethodTag>>;
      handle: number;
      self: number;
      arity: number;
    }
  >();
  const profileTypes = profile && canonicalTypes(mod.types, new Map(), { id: 0 });
  const sites = (op: NeutralInstr | undefined) => {
    const site = op?.op === "call" ? op.callTargetProfile : undefined;
    return site && profile?.get(site.unitId)?.get(site.value);
  };
  if (profile) {
    const carriers = subtypesOf(types, profileTypes!, plan.carrier);
    const entries = new Map(resources.targets.map((target) => [physicalFunctionIndex(mod, target.handle), target]));
    const allTargets = new Set([...profile.values()].flatMap((values) => [...values.values()].flat()));
    for (const [index, fn] of mod.functions.entries()) {
      for (const row of rowsOf(fn.body, ALLOCATIONS_AND_CALLS)) {
        const { op } = siteAt(row);
        if (sites(op)) selectedCallers.add(index);
        if (op.op !== "record.new" || !op.sourceClosure) continue;
        const tag = privateMethodTag(op);
        if (!tag) continue;
        const callee = physicalFunctionIndex(mod, op.sourceClosure.target);
        const target = entries.get(callee);
        if (
          !target?.unitId ||
          !carriers.has(tag.type) ||
          profileTypes![target.self] !== profileTypes![plan.carrier] ||
          !allTargets.has(target.unitId) ||
          profileTargets.has(target.unitId) ||
          tag.tag !== callee
        )
          continue;
        const fn = mod.functions[callee]!;
        if (
          !(target.arity === 1 && profileTypes![fn.typeIdx] === profileTypes![plan.type]) &&
          !(
            target.arity === 0 &&
            zero &&
            (zero.allocation === undefined || zero.allocation === target.allocation) &&
            profileTypes![fn.typeIdx] === profileTypes![zero.type] &&
            !readsExtraArguments(fn.body)
          )
        )
          continue;
        profileTargets.set(target.unitId, { tag, handle: target.handle, self: target.self, arity: target.arity });
      }
    }
  }
  let usedArgless = false;
  for (const index of selectedCallers) {
    const fn = mod.functions[index]!;
    const sig = signature(types, fn.typeIdx);
    if (sig?.kind !== "func") continue;
    const target = sig.params.length + fn.locals.length;
    const savedTag = target + 1;
    let usesTagLocal = false;
    let changed = false;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const known = memo.get(ops);
      if (known) return known;
      const body: NeutralInstr[] = [];
      memo.set(ops, body);
      for (const [i, op] of ops.entries()) {
        if (op.op !== "if" || !match(ops[i - 1], builtinIdentity)) {
          body.push(rewriteChildren(op, rewrite));
          continue;
        }
        const [receiver, callee, arg, invoke] = op.then;
        if (
          receiver?.op !== "local.get" ||
          callee?.op !== "local.get" ||
          arg?.op !== "local.get" ||
          !match(invoke, plan.dispatcher)
        ) {
          body.push(rewriteChildren(op, rewrite));
          continue;
        }
        const hits = (sites(invoke) ?? []).flatMap((id) => {
          const selected = profileTargets.get(id);
          return selected ? [selected] : [];
        });
        if (!hits.length && !originalCallers.has(index)) {
          body.push(rewriteChildren(op, rewrite));
          continue;
        }
        changed = true;
        const fallback: NeutralInstr[] = [receiver, callee, arg, invoke!];
        if (argless) usedArgless = true;
        const typed: NeutralInstr[] = [
          callee,
          { op: "object.is", type: plan.carrier },
          {
            op: "if",
            blockType: { kind: "val", type: i32 },
            then: [
              callee,
              { op: "object.as", type: plan.carrier },
              plan.code,
              tee(target),
              { op: "object.is", type: plan.type },
            ],
            else: [n(0)],
          },
          {
            op: "if",
            blockType: result,
            then: buildClosureMethodCallBody(
              { selfTypeIdx: plan.carrier, funcTypeIdx: plan.type },
              callee.index,
              target,
              [],
              [arg, receiver],
            ),
            else: argless
              ? [
                  callee,
                  { op: "object.is", type: argless.index },
                  {
                    op: "if",
                    blockType: result,
                    then: [
                      callee,
                      { op: "object.as", type: plan.carrier },
                      receiver,
                      n(0),
                      { op: "object.null", type: COMPARABLE_OBJECT },
                      callee,
                      { op: "object.as", type: argless.index },
                      { ...plan.code, type: argless.index },
                      { op: "function.call", type: argless.type },
                    ],
                    else: fallback,
                  },
                ]
              : fallback,
          },
        ];
        const groups = new Map<number, typeof hits>();
        for (const hit of hits) {
          const type = profileTypes![hit.tag.type]!;
          const members = groups.get(type) ?? [];
          members.push(hit);
          groups.set(type, members);
        }
        let direct = typed;
        if (groups.size) {
          const empty = { kind: "empty" } as const;
          const trials: NeutralInstr[] = [];
          for (const matches of groups.values()) {
            const { type, field } = matches[0]!.tag;
            const loadTag: NeutralInstr[] = [callee, { op: "object.as", type }, { op: "record.get", type, field }];
            const shared = matches.length > 1;
            const compare: NeutralInstr[] = shared ? [...loadTag, { op: "local.set", index: savedTag }] : [];
            usesTagLocal ||= shared;
            for (const { tag, handle, self, arity } of matches) {
              const view = layouts?.call(
                index,
                op.then,
                receiver.index,
                physicalFunctionIndex(mod, handle),
                arity === 1 ? 2 : 1,
              );
              const invoke = { op: "call" as const, funcIdx: view?.entry ?? handle };
              view?.record?.(invoke);
              compare.push(
                ...(shared ? [get(savedTag)] : loadTag),
                n(tag.tag),
                { op: "i32.eq" },
                {
                  op: "if",
                  blockType: empty,
                  then: [
                    callee,
                    { op: "object.as", type: self },
                    ...(arity === 1
                      ? [arg, receiver]
                      : [receiver, n(0), { op: "object.null", type: COMPARABLE_OBJECT } as const]),
                    ...(view ? [get(view.layout)] : []),
                    invoke,
                    { op: "br", depth: 3 },
                  ],
                },
              );
            }
            // Private tags are final. A different tag of this proven type
            // cannot belong to another (canonically distinct) group.
            compare.push({ op: "br", depth: 1 });
            trials.push(callee, { op: "object.is", type }, { op: "if", blockType: empty, then: compare });
          }
          direct = [
            { op: "block", blockType: result, body: [{ op: "block", blockType: empty, body: trials }, ...typed] },
          ];
        }
        body.push({
          ...op,
          then: [...direct, ...rewrite(op.then.slice(4))],
          ...(op.else && { else: rewrite(op.else) }),
        });
      }
      return body;
    };
    const body = rewrite(fn.body);
    if (changed) {
      mod.functions[index] = {
        ...fn,
        locals: [
          ...fn.locals,
          { name: "contextCode", type: { kind: "funcref" } },
          ...(usesTagLocal ? [{ name: "profiledClosureTag", type: i32 }] : []),
        ],
        body,
      };
    }
  }
  if (usedArgless && argless) {
    const allocations = argless.sites;
    mod.types.push(argless.marker);
    for (const index of allocations.owners) {
      const fn = mod.functions[index]!;
      const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
      const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
        const cached = memo.get(ops);
        if (cached) return cached;
        const next: NeutralInstr[] = [];
        memo.set(ops, next);
        for (const [i, op] of ops.entries()) {
          next.push(
            op.op === "record.new" && op.type === allocations.type && allocations.matches(ops, i)
              ? { ...op, type: argless.index }
              : rewriteChildren(op, rewrite),
          );
        }
        return next;
      };
      mod.functions[index] = withBody(fn, rewrite(fn.body));
    }
  }
  layouts?.finish();
  return plan;
}
