// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  assertPreparedIrAsyncRuntimeCurrent,
  awaitedOperand,
  planReturnEntries,
  planSuspendOperand,
  PLAN_FUNC_KIND,
} from "../../../ir/runtime/async-attachment.js";
import type {
  CurrentPreparedIrAsyncRuntime,
  PreparedIrFunction as IrFunction,
} from "../../../ir/runtime/contracts/prepared.js";
import type { IrAsyncPlan, IrAsyncSuspendTerminator } from "../../../ir/core/async-plan.js";
import { irCallableBindingKey } from "../../../ir/core/callable-bindings.js";
import { irTypeEquals } from "../../../ir/core/types.js";
import type { IrInstr, IrValueId } from "../../../ir/core/nodes.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import { emitPreparedFrame } from "../../../runtime/wasmgc/async/prepared-async-frame-engine.js";
import { emitPreparedGeneratorFrame } from "../../../runtime/wasmgc/frame/prepared-generator-frame-engine.js";
import type {
  PreparedFrameCommonResources,
  PreparedFrameOperation,
  PreparedFrameOutput,
  PreparedFramePlan,
  PreparedFrameSuspendEdge,
  PreparedFrameTerminator,
  PreparedGeneratorFrameOutput,
  PreparedIrAsyncFrameResources,
  PreparedIrFrameMapping,
  PreparedIrGeneratorFrameResources,
} from "../../../runtime/wasmgc/async/prepared-async-frame-types.js";

const ext: ValType = { kind: "externref" };
function sameType(a: ValType, b: ValType): boolean {
  return (
    a.kind === b.kind &&
    (!(a.kind === "ref" || a.kind === "ref_null") ||
      ((b.kind === "ref" || b.kind === "ref_null") && a.typeIdx === b.typeIdx))
  );
}

function fail(why: string): never {
  throw new Error(`prepared async adapter: ${why}`);
}

type IrFrameResources = PreparedFrameCommonResources & PreparedIrFrameMapping;
type CallTarget = {
  readonly handle: IrFrameResources["operations"][number];
  readonly params: readonly ValType[];
  readonly results: readonly ValType[];
};

/** Checks the owner and the state graph of kind `kind`; returns the owner check that runs again after emission. */
function frameOwner(
  fn: IrFunction,
  currentRuntime: CurrentPreparedIrAsyncRuntime,
  resources: IrFrameResources,
  kind: IrAsyncPlan["kind"],
): () => void {
  const assertOwner = (): void => {
    if (fn.asyncRuntime !== currentRuntime || resources.owner !== fn.unitId)
      fail("foreign owner or runtime attachment");
    assertPreparedIrAsyncRuntimeCurrent(fn.unitId, fn.name, fn.asyncPlan, currentRuntime);
    resources.assertCurrent();
  };
  assertOwner();
  const semantic = currentRuntime.plan;
  if (
    semantic.kind !== kind ||
    fn.funcKind !== PLAN_FUNC_KIND[kind] ||
    semantic.entry !== 0 ||
    (semantic.handlers.length && kind !== "generator") ||
    currentRuntime.states.length !== semantic.states.length
  )
    fail("unsupported state graph");
  return assertOwner;
}

/** The bijection of the plan's values and calls onto the bound frame values and call targets. */
function frameValues(semantic: IrAsyncPlan, resources: IrFrameResources) {
  const layouts = resources.values.map((v) => ({ ...v, type: { ...v.type } as ValType }));
  const values = new Map(layouts.map((v) => [v.id, v]));
  const logical = new Map(semantic.values.map((v) => [Number(v.value), v.type]));
  const calls = new Map(
    [...resources.callTargets].map(([key, handle]) => {
      const signature = resources.callSignatures.get(key);
      if (!signature) return fail("missing accepted call signature");
      const target: CallTarget = {
        handle,
        params: signature.params.map((type) => ({ ...type }) as ValType),
        results: signature.results.map((type) => ({ ...type }) as ValType),
      };
      return [key, target] as const;
    }),
  );
  if (resources.callSignatures.size !== calls.size) fail("call signature mapping is not a bijection");
  if (values.size !== layouts.length || values.size !== logical.size || layouts.some((v) => !logical.has(v.id)))
    fail("value mapping is not a bijection");
  for (const [index, param] of semantic.params.entries()) {
    if (values.get(Number(param.value))?.param !== index) fail("parameter mapping mismatch");
  }
  const spills = new Set(semantic.spills.map((v) => Number(v.value)));
  for (const value of layouts) {
    if (value.param !== undefined && semantic.params[value.param]?.value !== value.id)
      fail("foreign parameter mapping");
    if ((value.spill !== undefined) !== (spills.has(value.id) && value.param === undefined))
      fail("spill mapping mismatch");
  }
  const typeOf = (id: number): ValType => values.get(id)?.type ?? fail(`missing value ${id}`);
  const conversion = (from: ValType, to: ValType): PreparedFrameOperation => {
    if (sameType(from, to)) return () => {};
    if (!resources.conversions.some((c) => sameType(c.from, from) && sameType(c.to, to)))
      fail("unplanned value conversion");
    return (e) => e.convert(from, to);
  };
  const get = (id: number, to?: ValType): PreparedFrameOperation => {
    const from = typeOf(id);
    const convert = to ? conversion(from, to) : () => {};
    return (e) => {
      e.body.push({ op: "local.get", index: e.local(id) });
      convert(e);
    };
  };
  return { semantic, layouts, values, logical, calls, typeOf, conversion, get };
}
type FrameValues = ReturnType<typeof frameValues>;

/** One accepted constant or call, lowered to its frame operation. */
function frameInstruction(m: FrameValues, resources: IrFrameResources, instr: IrInstr): PreparedFrameOperation {
  const { logical, calls, typeOf, conversion, get } = m;
  const result = (instr: IrInstr): number => {
    if (
      instr.result === null ||
      instr.resultType === null ||
      !logical.has(Number(instr.result)) ||
      !irTypeEquals(logical.get(Number(instr.result))!, instr.resultType)
    )
      fail("untyped or foreign instruction result");
    return Number(instr.result);
  };
  if (instr.kind === "const") {
    const id = result(instr);
    if (instr.value.kind === "undefined") {
      if (resources.undefinedSource.kind !== "helper") fail("missing canonical undefined");
      const convert = conversion(ext, typeOf(id));
      return (e) => {
        e.undefinedValue();
        convert(e);
        e.body.push({ op: "local.set", index: e.local(id) });
      };
    }
    let op: Instr;
    let type: ValType;
    switch (instr.value.kind) {
      case "f64":
        op = { op: "f64.const", value: instr.value.value };
        type = { kind: "f64" };
        break;
      case "f32":
        op = { op: "f32.const", value: instr.value.value };
        type = { kind: "f32" };
        break;
      case "i64":
        op = { op: "i64.const", value: instr.value.value };
        type = { kind: "i64" };
        break;
      case "i32":
        op = { op: "i32.const", value: instr.value.value };
        type = { kind: "i32" };
        break;
      case "bool":
        op = { op: "i32.const", value: instr.value.value ? 1 : 0 };
        type = { kind: "i32" };
        break;
      case "null":
        op = { op: "ref.null.extern" };
        type = ext;
        break;
      default:
        return fail("unsupported constant");
    }
    const convert = conversion(type, typeOf(id));
    return (e) => {
      e.body.push(op);
      convert(e);
      e.body.push({ op: "local.set", index: e.local(id) });
    };
  }
  if (instr.kind !== "call") return fail(`unsupported instruction ${instr.kind}`);
  const target = calls.get(irCallableBindingKey(instr.target.binding));
  if (!target || !resources.operations.includes(target.handle)) return fail("missing accepted call binding");
  if (target.params.length !== instr.args.length || target.results.length > 1)
    return fail("unsupported call signature");
  const args = instr.args.map((id, index) => get(Number(id), target.params[index]!));
  const id = instr.result === null ? undefined : result(instr);
  if (id !== undefined && target.results.length !== 1) return fail("missing call result");
  const convert = id === undefined ? undefined : conversion(target.results[0]!, typeOf(id));
  return (e) => {
    for (const arg of args) arg(e);
    e.body.push(e.call(target.handle));
    if (id !== undefined) {
      convert!(e);
      e.body.push({ op: "local.set", index: e.local(id) });
    } else if (target.results.length === 1) e.body.push({ op: "drop" });
  };
}

/** Every state; `suspend` completes a suspend's edge with the payload of the frame's kind. */
function frameStates<S extends PreparedFrameSuspendEdge>(
  m: FrameValues,
  currentRuntime: CurrentPreparedIrAsyncRuntime,
  resources: IrFrameResources,
  suspend: (term: IrAsyncSuspendTerminator, edge: PreparedFrameSuspendEdge) => S,
): PreparedFramePlan<S>["states"] {
  const { semantic, values, typeOf, conversion, get } = m;
  const handlers = new Map(semantic.handlers.map((handler) => [handler.id, handler] as const));
  const restores = new Map<number, Set<number>>();
  const returnTo = planReturnEntries(semantic);
  const restoreAt = (state: number, live: readonly IrValueId[]): void => {
    const restore = restores.get(state) ?? new Set<number>();
    for (const id of live) {
      typeOf(Number(id));
      restore.add(Number(id));
    }
    restores.set(state, restore);
  };
  for (const state of semantic.states) {
    const term = state.terminator;
    if (term.kind !== "suspend") continue;
    const next = semantic.states[Number(term.resume.state)];
    if (next?.resume?.value !== term.resume.value || next.resume.source !== "fulfilled")
      fail("unsupported suspend edge");
    restoreAt(Number(term.resume.state), term.live);
    // A `return(v)` enters its return entry directly, which restores what the suspend kept.
    const returned = returnTo.get(term.resume.state);
    if (returned !== undefined) restoreAt(Number(returned), term.live);
  }
  const directTarget = (id: number): number => {
    if (!semantic.states[id] || semantic.states[id]!.resume) fail("invalid direct successor");
    return id;
  };
  return semantic.states.map((state, index) => {
    const projected = currentRuntime.states[index]!;
    if (state.id !== index || projected.id !== state.id) fail("state identity mismatch");
    const body = projected.body.map((instr) => frameInstruction(m, resources, instr));
    for (const update of state.updates ?? []) {
      if (values.get(Number(update.target))?.param !== undefined) fail("updated parameter needs a mutable carrier");
      const read = get(Number(update.value), typeOf(Number(update.target)));
      body.push((e) => {
        read(e);
        e.body.push({ op: "local.set", index: e.local(Number(update.target)) });
      });
    }
    let resume: PreparedFrameOperation | undefined;
    if (state.resume) {
      // A catch entry continues the activation that threw, whose values are still in its locals.
      if ((state.resume.source === "rejected") === restores.has(index)) fail("unbound resume state");
      const id = Number(state.resume.value);
      const convert = conversion(ext, typeOf(id));
      resume = (e) => {
        e.resumeValue();
        convert(e);
        e.body.push({ op: "local.set", index: e.local(id) });
      };
    }
    const term = state.terminator;
    let terminator: PreparedFrameTerminator<S>;
    switch (term.kind) {
      case "suspend":
        terminator = suspend(term, { kind: "suspend", next: Number(term.resume.state), live: term.live.map(Number) });
        break;
      case "resolve": {
        if (term.value === undefined && resources.undefinedSource.kind !== "helper")
          fail("missing canonical undefined");
        terminator = {
          kind: "resolve",
          value: term.value === undefined ? (e) => e.undefinedValue() : get(Number(term.value), ext),
        };
        break;
      }
      case "reject":
        terminator = { kind: "reject", reason: get(Number(term.reason), ext) };
        break;
      case "goto":
        terminator = { kind: "goto", target: directTarget(Number(term.target)) };
        break;
      case "branch": {
        if (typeOf(Number(term.condition)).kind !== "i32") fail("branch condition is not i32");
        terminator = {
          kind: "branch",
          condition: get(Number(term.condition)),
          whenTrue: directTarget(Number(term.ifTrue)),
          whenFalse: directTarget(Number(term.ifFalse)),
        };
        break;
      }
      default:
        return fail(`unsupported terminator ${term.kind}`);
    }
    const handler = state.handler === undefined ? undefined : handlers.get(state.handler);
    return {
      id: index,
      restore: [...(restores.get(index) ?? [])],
      ...(resume ? { resume } : {}),
      ...(handler ? { catchTo: Number(handler.entry) } : {}),
      ...(returnTo.has(state.id) ? { returnTo: Number(returnTo.get(state.id)) } : {}),
      body(e) {
        for (const op of body) op(e);
      },
      terminator,
    };
  });
}

/** The engine's re-check: the owner, then the bound values and calls exactly as mapped before emission. */
function mappingGuard(m: FrameValues, resources: IrFrameResources, assertOwner: () => void): () => void {
  const { layouts, calls } = m;
  return () => {
    assertOwner();
    if (
      resources.values.length !== layouts.length ||
      resources.values.some((v, i) => {
        const old = layouts[i]!;
        return v.id !== old.id || v.param !== old.param || v.spill !== old.spill || !sameType(v.type, old.type);
      }) ||
      resources.callTargets.size !== calls.size ||
      resources.callSignatures.size !== calls.size ||
      [...calls].some(([key, call]) => {
        const now = resources.callSignatures.get(key);
        return (
          !now ||
          resources.callTargets.get(key) !== call.handle ||
          now.params.length !== call.params.length ||
          now.results.length !== call.results.length ||
          now.params.some((t, i) => !sameType(t, call.params[i]!)) ||
          now.results.some((t, i) => !sameType(t, call.results[i]!))
        );
      })
    )
      fail("bound IR mapping changed during emission");
  };
}

/** Lower only C-accepted IR; no allocation, provider discovery or publication. */
export function emitPreparedIrAsyncFrame(
  fn: IrFunction,
  currentRuntime: CurrentPreparedIrAsyncRuntime,
  resources: PreparedIrAsyncFrameResources,
): PreparedFrameOutput {
  const assertOwner = frameOwner(fn, currentRuntime, resources, "async-function");
  if ((currentRuntime.kind === "host-wasmgc") !== (resources.runtime.kind === "host")) fail("runtime carrier mismatch");
  const m = frameValues(currentRuntime.plan, resources);
  const states = frameStates(m, currentRuntime, resources, (term, edge) => ({
    ...edge,
    awaited: m.get(Number(awaitedOperand(term, (cause) => fail(`${cause} suspend`))), ext),
  }));
  return emitPreparedFrame(
    { owner: fn.unitId, handlers: [], values: m.layouts, states },
    { ...resources, assertCurrent: mappingGuard(m, resources, assertOwner) },
  );
}

/** The generator sibling: a yield hands out its operand, (#8038) the start suspend the generator's function object. */
export function emitPreparedIrGeneratorFrame(
  fn: IrFunction,
  currentRuntime: CurrentPreparedIrAsyncRuntime,
  resources: PreparedIrGeneratorFrameResources,
): PreparedGeneratorFrameOutput {
  const assertOwner = frameOwner(fn, currentRuntime, resources, "generator");
  if (currentRuntime.kind !== "standalone-native-wasmgc") fail("runtime carrier mismatch");
  const m = frameValues(currentRuntime.plan, resources);
  const states = frameStates(m, currentRuntime, resources, (term, edge) => {
    const yielded = planSuspendOperand("generator", term, (cause) => fail(`${cause} suspend`));
    const delegated = term.cause === "yield" && term.delegated;
    return { ...edge, yielded: m.get(Number(yielded), ext), ...(delegated ? { delegated } : {}) };
  });
  return emitPreparedGeneratorFrame(
    { owner: fn.unitId, handlers: [], values: m.layouts, states },
    { ...resources, assertCurrent: mappingGuard(m, resources, assertOwner) },
  );
}
