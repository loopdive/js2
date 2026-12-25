// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { buildStandardTryTable, type StandardEhHandler } from "../../../wasm/physical/exception-control.js";
import { ext, RESUME_MODE } from "../../../shared/contracts/frame-auxiliaries.js";
import { defaultSpillInstr } from "./frame-defaults.js";
import { armsBehind, branchByState, structuredStates, type StateControl } from "./state-control.js";
import type {
  PreparedFrameCommonResources,
  PreparedFrameHandle,
  PreparedFrameEmission,
  PreparedFrameFunction,
  PreparedFrameOperation,
  PreparedFramePlan,
  PreparedFrameSuspendEdge,
} from "../async/prepared-async-frame-types.js";

const empty = { kind: "empty" } as const;
/** The resume mode that delivers an abrupt throw; the frame's mode field (2) holds it. */
export const THROW_MODE = RESUME_MODE.throw;
export const get = (index: number): PlainInstr => ({ op: "local.get", index });
export const set = (index: number): PlainInstr => ({ op: "local.set", index });
export const constant = (value: number): PlainInstr => ({ op: "i32.const", value });

/** `if (read == value) then`, the shape of every state and mode test. */
export function whenEquals(read: readonly NeutralInstr[], value: number, then: NeutralInstr[]): NeutralInstr[] {
  return [...read, constant(value), { op: "i32.eq" }, { op: "if", blockType: empty, then }];
}

export function physicalIndex<T extends object>(target: T, resolved: { index: number; target: T }): number {
  if (resolved.target !== target || !Number.isInteger(resolved.index) || resolved.index < 0) {
    throw new Error("prepared frame has an unbound or foreign allocator handle");
  }
  return resolved.index;
}

type FramePlan = PreparedFramePlan<PreparedFrameSuspendEdge>;
const planValue = (plan: FramePlan, id: number) => plan.values.find((v) => v.id === id);
/** The frame field of a parameter or a spilled value. */
const fieldOf = (value: FramePlan["values"][number]): number =>
  value.param === undefined ? value.spill! : 5 + value.param;

function sameType(a: ValType, b: ValType): boolean {
  return a.kind === b.kind && (!("typeIdx" in a) || ("typeIdx" in b && a.typeIdx === b.typeIdx));
}

/** Resolve the frame, the tag and every callable a kind emits, once, before emission. */
export function bindFrame(r: PreparedFrameCommonResources, functions: readonly PreparedFrameFunction[]) {
  const functionIndex = (h: PreparedFrameFunction): number => physicalIndex(h.target, r.allocator.function(h));
  const frame = physicalIndex(r.frame.target, r.allocator.type(r.frame));
  const tag = physicalIndex(r.exceptionTag.target, r.allocator.tag(r.exceptionTag));
  const indices = new Map(functions.map((fn) => [fn, functionIndex(fn)] as const));
  const checkedIndex = (h: PreparedFrameFunction): number => {
    const index = functionIndex(h);
    if (indices.get(h) !== index) throw new Error("prepared frame allocator changed during emission");
    return index;
  };
  return {
    frame,
    tag,
    functionIndex: checkedIndex,
    functions: functions.map((fn) => [fn.target, indices.get(fn)!] as const),
    call: (h: PreparedFrameFunction): PlainInstr => ({ op: "call", funcIdx: checkedIndex(h) }),
    field: (index: number): NeutralInstr => ({ op: "record.get", type: frame, field: index }),
    store: (index: number): NeutralInstr => ({ op: "record.set", type: frame, field: index }),
  };
}
export type BoundFrame = ReturnType<typeof bindFrame>;

/** The entry, resume and step functions of one frame are distinct allocations. */
export function assertDistinctMachinery(functions: readonly PreparedFrameHandle<WasmFunction>[]): void {
  if (new Set(functions.map((fn) => fn.target)).size !== functions.length)
    throw new Error("prepared frame machinery aliases another allocated function");
}

/** After emission, `recheck` (the kind's preflight and binding) must resolve every index as before. */
export function assertEmissionUnchanged<B extends BoundFrame>(
  r: PreparedFrameCommonResources,
  before: B,
  recheck: () => B,
): B {
  const after = recheck();
  if (
    after.frame !== before.frame ||
    after.tag !== before.tag ||
    after.functions.length !== before.functions.length ||
    after.functions.some(
      ([target, index], i) => before.functions[i]?.[0] !== target || before.functions[i]?.[1] !== index,
    )
  )
    throw new Error("prepared frame allocator changed during emission");
  r.assertCurrent();
  return after;
}

/** No allocations or published function bodies on either side of this check. */
export function preflightFramePlan(plan: FramePlan, r: PreparedFrameCommonResources): void {
  r.assertCurrent();
  if (plan.owner !== r.owner) throw new Error("prepared frame has a foreign owner projection");
  if (plan.handlers.length) throw new Error("prepared frame handlers require separate validated materialization");
  if (!plan.states.length || plan.states.some((s, i) => s.id !== i))
    throw new Error("prepared frame state IDs are not dense and unique");
  const ids = new Set(plan.values.map((v) => v.id));
  if (ids.size !== plan.values.length) throw new Error("prepared frame has duplicate values");
}

/** The sealed layout: fields 0-4, the parameters, the spills, then the kind's `trailing` fields, last and in order. */
export function preflightFrameLayout(plan: FramePlan, r: PreparedFrameCommonResources, trailing: readonly number[]) {
  const fields = r.frame.target.fields;
  const params = plan.values
    .filter((v) => v.param !== undefined)
    .map((v) => v.param!)
    .sort((a, b) => a - b);
  if (params.some((param, index) => param !== index))
    throw new Error("prepared frame parameter positions are not dense and unique");
  const spillEnd = fields.length - trailing.length;
  if (trailing.some((field, i) => !Number.isInteger(field) || field < 5 + params.length || field !== spillEnd + i)) {
    throw new Error("prepared frame result field is outside the sealed layout");
  }
  const fixedTypes = ["i32", "externref", "i32", "externref", "externref"];
  if (fixedTypes.some((kind, index) => fields[index]?.type.kind !== kind || !fields[index]?.mutable)) {
    throw new Error("prepared frame fixed fields do not match the sealed layout");
  }
  const occupied = new Set<number>([0, 1, 2, 3, 4, ...trailing]);
  for (const value of plan.values) {
    if (value.param === undefined && value.spill === undefined) continue;
    const field = fieldOf(value);
    if (
      !Number.isInteger(field) ||
      occupied.has(field) ||
      !fields[field] ||
      !sameType(fields[field]!.type, value.type) ||
      (value.param !== undefined && value.spill !== undefined) ||
      (value.param === undefined && (field < 5 + params.length || field >= spillEnd || !fields[field]!.mutable))
    ) {
      throw new Error("prepared frame has an invalid parameter/spill field layout");
    }
    occupied.add(field);
  }
  for (const conversion of r.conversions) {
    if (conversion.operation.kind === "helper" && !r.operations.includes(conversion.operation.target)) {
      throw new Error("prepared frame conversion has no accepted helper");
    }
  }
  if (r.undefinedSource.kind === "helper" && !r.operations.includes(r.undefinedSource.target)) {
    throw new Error("prepared frame undefined source has no accepted helper");
  }
  const target = (id: number): void => {
    if (!Number.isInteger(id) || !plan.states[id]) throw new Error("prepared frame has a missing successor");
  };
  for (const state of plan.states) {
    const term = state.terminator;
    for (const routed of [state.catchTo, state.returnTo]) {
      if (routed === undefined) continue;
      target(routed);
      if (!plan.states[routed]!.resume) throw new Error("prepared frame routes to a state without a resume operation");
    }
    if (term.kind === "suspend") target(term.next);
    if (term.kind === "goto") target(term.target);
    if (term.kind === "branch") {
      target(term.whenTrue);
      target(term.whenFalse);
    }
    for (const id of [...state.restore, ...(term.kind === "suspend" ? term.live : [])]) {
      const value = planValue(plan, id);
      if (!value || (value.param === undefined && value.spill === undefined))
        throw new Error(`prepared frame missing spill ${id}`);
    }
  }
  if (occupied.size !== fields.length) throw new Error("prepared frame layout contains an unplanned field");
  r.assertCurrent();
}

/** Allocate a frame from the entry's parameters; `slots` supplies the kind's own fields. */
export function newFrame(
  plan: FramePlan,
  r: PreparedFrameCommonResources,
  frame: number,
  slots: ReadonlyMap<number, NeutralInstr>,
): NeutralInstr[] {
  const fields = r.frame.target.fields;
  return [
    ...fields.map((field, i) => {
      const param = plan.values.find((v) => v.param !== undefined && 5 + v.param === i);
      return slots.get(i) ?? (param ? get(param.param!) : defaultSpillInstr(field.type));
    }),
    { op: "record.new", type: frame },
  ];
}

interface FrameScope {
  readonly scratch: readonly number[];
  readonly reason: number;
}

/** The per-kind half of a resume function. */
export interface FrameKind<S extends PreparedFrameSuspendEdge> {
  /** Allocated after the values, before `reason`. */
  readonly scratch: readonly LocalDef[];
  bind(scope: FrameScope): {
    /** Where the dispatch reads and `goto`/`branch` write the current state. */
    readonly cell: { readonly read: readonly NeutralInstr[]; write(id: number): NeutralInstr[] };
    /** Runs after parameter hydration, before the `try_table`. */
    readonly prologue: readonly NeutralInstr[];
    /** Completes abruptly with the reason in `scope.reason`. */
    readonly reject: readonly NeutralInstr[];
    /** Handlers after the shared tag catch. */
    readonly catches: readonly StandardEhHandler<NeutralInstr>[];
    /** `park` stores the resume state and the live spills in the frame. */
    suspend(term: S, e: PreparedFrameEmission, park: readonly NeutralInstr[]): void;
    resolve(value: PreparedFrameOperation, e: PreparedFrameEmission): void;
  };
}

/** The states that a resume or a caught throw enters after `state`. */
const enteredThroughFrame = ({ terminator, catchTo, returnTo }: FramePlan["states"][number]): number[] =>
  [terminator.kind === "suspend" ? terminator.next : undefined, catchTo, returnTo].filter((id) => id !== undefined);

/**
 * (#8137) A throw in a protected state re-enters the dispatch at its catch entry, which reads the value as its resume and
 * restores what it needs. The caught `reason` is in its local; in any other state this runs on. `forget` clears the locals:
 * without it, what a loop's head reads would seem to cross the exception edges as well.
 */
function catchRoutes(
  { states }: FramePlan,
  { store }: BoundFrame,
  cell: ReturnType<FrameKind<PreparedFrameSuspendEdge>["bind"]>["cell"],
  reason: number,
  forget: readonly NeutralInstr[],
): NeutralInstr[] {
  const caught = states.flatMap(({ id, catchTo }) => (catchTo === undefined ? [] : [[id, catchTo] as const]));
  if (!caught.length) return [];
  const entries = [...new Set(caught.map(([, entry]) => entry))];
  const armOf = new Map(caught.map(([id, entry]) => [id, entries.indexOf(entry)]));
  const arms = entries.map((entry, index): NeutralInstr[] => [
    ...cell.write(entry),
    // Out of the arms behind this one, to the common end.
    { op: "br", depth: entries.length - 1 - index },
  ]);
  const enter: NeutralInstr[] = [
    ...forget,
    get(0),
    get(reason),
    store(1),
    get(0),
    constant(RESUME_MODE.next),
    store(2),
    // To the loop around the `try_table`.
    { op: "br", depth: 2 },
  ];
  return [
    {
      op: "block",
      blockType: empty,
      body: [
        { op: "block", blockType: empty, body: armsBehind(branchByState(cell.read, armOf, entries.length + 1), arms) },
        ...enter,
      ],
    },
  ];
}

/** The resume function's state machine, shared by every frame kind. */
export function emitFrameDispatch<S extends PreparedFrameSuspendEdge>(
  plan: PreparedFramePlan<S>,
  r: PreparedFrameCommonResources,
  bound: BoundFrame,
  /** The resume function's parameters: the frame, then the kind's own. */
  resumeParams: 1 | 3,
  kind: FrameKind<S>,
): NeutralFunction {
  const { field, store } = bound;
  const locals: LocalDef[] = [];
  const alloc = (local: LocalDef): number => {
    locals.push(local);
    return locals.length + resumeParams - 1;
  };
  const values = new Map(plan.values.map((v) => [v.id, alloc({ name: `value_${v.id}`, type: v.type })]));
  const scratch = kind.scratch.map(alloc);
  const reason = alloc({ name: "reason", type: ext });
  const k = kind.bind({ scratch, reason });
  const local = (id: number): number => {
    const index = values.get(id);
    if (index === undefined) throw new Error(`prepared frame lost value ${id}`);
    return index;
  };
  const operationCall = (h: PreparedFrameFunction): NeutralInstr => {
    if (!r.operations.includes(h)) throw new Error("prepared frame operation uses an unaccepted callable");
    return bound.call(h);
  };
  const spill = (id: number): NeutralInstr[] => [get(0), get(local(id)), store(fieldOf(planValue(plan, id)!))];
  /** Parameters and kept values stand in the frame already. */
  const parked = (id: number): boolean => planValue(plan, id)!.param === undefined && !plan.kept.has(id);
  /** The values that a state reads and did not define itself. */
  const carried = new Set<number>();
  const operation = (body: NeutralInstr[], defined: Set<number>): PreparedFrameEmission => ({
    body,
    local(id) {
      if (!defined.has(id)) carried.add(id);
      return local(id);
    },
    define(id) {
      defined.add(id);
      body.push(set(local(id)));
      if (plan.kept.has(id)) body.push(...spill(id));
    },
    call: operationCall,
    resumeValue() {
      body.push(get(0), field(1));
    },
    convert(from, to) {
      const conversion = r.conversions.find((c) => sameType(c.from, from) && sameType(c.to, to));
      if (!conversion) throw new Error("prepared frame has no accepted value conversion");
      const op = conversion.operation;
      if (op.kind === "helper") body.push(operationCall(op.target));
      else if (op.kind === "numeric") body.push({ op: op.op });
    },
    undefinedValue() {
      if (r.undefinedSource.kind !== "helper") throw new Error("prepared frame has no accepted canonical undefined");
      body.push(operationCall(r.undefinedSource.target));
    },
  });
  const hydrate = (id: number): NeutralInstr[] => [get(0), field(fieldOf(planValue(plan, id)!)), set(local(id))];
  const throwTag: NeutralInstr = { op: "throw", tagIdx: bound.tag };
  const caught = plan.states.filter((state) => state.catchTo !== undefined);
  // (#8137) With handlers, a delivered throw is thrown inside the dispatch, so that the catch below routes it.
  const delivered = caught.length ? [get(0), field(4), throwTag] : [get(0), field(4), set(reason), ...k.reject];
  const emit: StateControl["emit"] = (id, jump, isSmaller) => {
    const state = plan.states[id]!;
    const body: NeutralInstr[] = state.restore.flatMap(hydrate);
    const code = operation(body, new Set(state.restore));
    if (state.resume) {
      body.push(...whenEquals([get(0), field(2)], THROW_MODE, delivered));
      state.resume(code);
    }
    state.body(code);
    const term = state.terminator;
    if (term.kind === "resolve") k.resolve(term.value, code);
    else if (term.kind === "reject") {
      term.reason(code);
      body.push(throwTag);
    } else if (term.kind === "goto") body.push(...jump(term.target));
    else if (term.kind === "branch") {
      term.condition(code);
      // The larger side stands behind the `if`, so that a long function does not nest deeply.
      const turned = isSmaller(term.whenFalse, term.whenTrue);
      const [within, behind] = turned ? [term.whenFalse, term.whenTrue] : [term.whenTrue, term.whenFalse];
      if (turned) body.push({ op: "i32.eqz" });
      body.push({ op: "if", blockType: empty, then: jump(within, 1) }, ...jump(behind));
    } else k.suspend(term, code, [get(0), constant(term.next), store(0), ...term.live.filter(parked).flatMap(spill)]);
    return body;
  };
  const dispatch = structuredStates({
    successors: plan.states.map(({ terminator: term }) => {
      if (term.kind === "goto") return [term.target];
      return term.kind === "branch" ? [term.whenTrue, term.whenFalse] : [];
    }),
    entries: [0, ...plan.states.flatMap(enteredThroughFrame)],
    emit,
    // The catch below asks the cell only for the handler of the state it names.
    move: (source, target, dispatched) =>
      dispatched || plan.states[source]!.catchTo !== plan.states[target]!.catchTo ? k.cell.write(target) : [],
    read: k.cell.read,
  });
  const routes = catchRoutes(
    plan,
    bound,
    k.cell,
    reason,
    [...carried].flatMap((id) => {
      const { param, type } = planValue(plan, id)!;
      return param === undefined ? [defaultSpillInstr(type), set(local(id))] : [];
    }),
  );
  const guarded = buildStandardTryTable(
    empty,
    [dispatch],
    [{ kind: "catch", tagIdx: bound.tag, payloadType: ext, body: [set(reason), ...routes, ...k.reject] }, ...k.catches],
  );
  return {
    locals,
    body: [
      ...plan.values.filter((v) => v.param !== undefined).flatMap((v) => hydrate(v.id)),
      ...k.prologue,
      caught.length ? { op: "loop", blockType: empty, body: [guarded] } : guarded,
    ],
  };
}
