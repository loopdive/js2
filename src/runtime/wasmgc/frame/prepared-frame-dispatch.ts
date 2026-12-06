// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { buildStandardTryTable, type StandardEhHandler } from "../../../wasm/physical/exception-control.js";
import { defaultSpillInstr } from "../async/frame-defaults.js";
import type {
  PreparedFrameCommonResources,
  PreparedFrameEmission,
  PreparedFrameFunction,
  PreparedFrameOperation,
  PreparedFramePlan,
  PreparedFrameSuspendEdge,
} from "../async/prepared-async-frame-types.js";

const empty = { kind: "empty" } as const;
const ext = { kind: "externref" } as const;
export const get = (index: number): Instr => ({ op: "local.get", index });
export const set = (index: number): Instr => ({ op: "local.set", index });
export const constant = (value: number): Instr => ({ op: "i32.const", value });

/** `struct.get`/`struct.set` of the bound frame type. */
export function frameAccess(frame: number) {
  return {
    field: (index: number): Instr => ({ op: "struct.get", typeIdx: frame, fieldIdx: index }),
    store: (index: number): Instr => ({ op: "struct.set", typeIdx: frame, fieldIdx: index }),
  };
}

export function physicalIndex<T extends object>(target: T, resolved: { index: number; target: T }): number {
  if (resolved.target !== target || !Number.isInteger(resolved.index) || resolved.index < 0) {
    throw new Error("prepared frame has an unbound or foreign allocator handle");
  }
  return resolved.index;
}

function sameType(a: ValType, b: ValType): boolean {
  return a.kind === b.kind && (!("typeIdx" in a) || ("typeIdx" in b && a.typeIdx === b.typeIdx));
}

/** Resolve the frame, the tag and every callable a kind emits, once, before emission. */
export function bindFrame(r: PreparedFrameCommonResources, functions: readonly PreparedFrameFunction[]) {
  const functionIndex = (h: PreparedFrameFunction): number => physicalIndex(h.target, r.allocator.function(h));
  const frame = physicalIndex(r.frame.target, r.allocator.type(r.frame));
  const tag = physicalIndex(r.exceptionTag.target, r.allocator.tag(r.exceptionTag));
  const indices = new Map(functions.map((fn) => [fn, functionIndex(fn)] as const));
  return {
    frame,
    tag,
    functionIndex(h: PreparedFrameFunction) {
      const index = functionIndex(h);
      if (indices.get(h) !== index) throw new Error("prepared frame allocator changed during emission");
      return index;
    },
    functions: functions.map((fn) => [fn.target, indices.get(fn)!] as const),
  };
}
export type BoundFrame = ReturnType<typeof bindFrame>;

export function callFor(bound: BoundFrame) {
  return (h: PreparedFrameFunction): Instr => ({ op: "call", funcIdx: bound.functionIndex(h) });
}

export function assertSameBinding(before: BoundFrame, after: BoundFrame): void {
  if (
    after.frame !== before.frame ||
    after.tag !== before.tag ||
    after.functions.length !== before.functions.length ||
    after.functions.some(
      ([target, index], i) => before.functions[i]?.[0] !== target || before.functions[i]?.[1] !== index,
    )
  )
    throw new Error("prepared frame allocator changed during emission");
}

/** No allocations or published function bodies on either side of this check. */
export function preflightFramePlan(
  plan: PreparedFramePlan<PreparedFrameSuspendEdge>,
  r: PreparedFrameCommonResources,
): void {
  r.assertCurrent();
  if (plan.owner !== r.owner) throw new Error("prepared frame has a foreign owner projection");
  if (plan.handlers.length) throw new Error("prepared frame handlers require separate validated materialization");
  if (!plan.states.length || plan.states.some((s, i) => s.id !== i))
    throw new Error("prepared frame state IDs are not dense and unique");
  const ids = new Set(plan.values.map((v) => v.id));
  if (ids.size !== plan.values.length) throw new Error("prepared frame has duplicate values");
}

/**
 * The sealed layout: fixed fields 0-4, the parameters, the spills, then the kind's `trailing` fields, which must be
 * the last fields in order.
 */
export function preflightFrameLayout(
  plan: PreparedFramePlan<PreparedFrameSuspendEdge>,
  r: PreparedFrameCommonResources,
  trailing: readonly number[],
): void {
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
    const field = value.param === undefined ? value.spill! : 5 + value.param;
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
    if (term.kind === "suspend") target(term.next);
    if (term.kind === "goto") target(term.target);
    if (term.kind === "branch") {
      target(term.whenTrue);
      target(term.whenFalse);
    }
    for (const id of [...state.restore, ...(term.kind === "suspend" ? term.live : [])]) {
      const value = plan.values.find((v) => v.id === id);
      if (!value || (value.param === undefined && value.spill === undefined))
        throw new Error(`prepared frame missing spill ${id}`);
    }
  }
  if (occupied.size !== fields.length) throw new Error("prepared frame layout contains an unplanned field");
  r.assertCurrent();
}

/** Allocate a frame from the entry's parameters; `slots` supplies the kind's own fields. */
export function newFrame(
  plan: PreparedFramePlan<PreparedFrameSuspendEdge>,
  r: PreparedFrameCommonResources,
  frame: number,
  slots: ReadonlyMap<number, Instr>,
): Instr[] {
  const fields = r.frame.target.fields;
  return [
    ...fields.map((field, i) => {
      const param = plan.values.find((v) => v.param !== undefined && 5 + v.param === i);
      return slots.get(i) ?? (param ? get(param.param!) : defaultSpillInstr(field.type));
    }),
    { op: "struct.new", typeIdx: frame },
  ];
}

/** What the dispatch reads from a kind's bound resources. */
export interface FrameDispatchInput extends Pick<
  PreparedFrameCommonResources,
  "operations" | "conversions" | "undefinedSource"
> {
  readonly frame: number;
  readonly tag: number;
  readonly call: (h: PreparedFrameFunction) => Instr;
  /** The resume function's parameters: the frame, then the kind's own. */
  readonly resumeParams: 1 | 3;
}

export interface FrameScope {
  readonly scratch: readonly number[];
  readonly reason: number;
}

/** The per-kind half of a resume function. */
export interface FrameKind<S extends PreparedFrameSuspendEdge> {
  /** Allocated after the values, before `reason`. */
  readonly scratch: readonly LocalDef[];
  bind(scope: FrameScope): {
    /** Where the dispatch reads and `goto`/`branch` write the current state. */
    readonly cell: { readonly read: readonly Instr[]; write(id: number): Instr[] };
    /** Runs after parameter hydration, before the `try_table`. */
    readonly prologue: readonly Instr[];
    /** Completes abruptly with the reason in `scope.reason`. */
    readonly reject: readonly Instr[];
    /** Handlers after the shared tag catch. */
    readonly catches: readonly StandardEhHandler[];
    /** `park` stores the resume state and the live spills in the frame. */
    suspend(term: S, e: PreparedFrameEmission, park: readonly Instr[]): void;
    resolve(value: PreparedFrameOperation, e: PreparedFrameEmission): void;
  };
}

/** The resume function's state machine, shared by every frame kind. */
export function emitFrameDispatch<S extends PreparedFrameSuspendEdge>(
  plan: PreparedFramePlan<S>,
  input: FrameDispatchInput,
  kind: FrameKind<S>,
): Pick<WasmFunction, "locals" | "body"> {
  const { field, store } = frameAccess(input.frame);
  const locals: LocalDef[] = [];
  const alloc = (local: LocalDef): number => {
    locals.push(local);
    return locals.length + input.resumeParams - 1;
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
  const operationCall = (h: PreparedFrameFunction): Instr => {
    if (!input.operations.includes(h)) throw new Error("prepared frame operation uses an unaccepted callable");
    return input.call(h);
  };
  const operation = (body: Instr[]): PreparedFrameEmission => ({
    body,
    local,
    call: operationCall,
    resumeValue() {
      body.push(get(0), field(1));
    },
    convert(from, to) {
      const conversion = input.conversions.find((c) => sameType(c.from, from) && sameType(c.to, to));
      if (!conversion) throw new Error("prepared frame has no accepted value conversion");
      const op = conversion.operation;
      if (op.kind === "helper") body.push(operationCall(op.target));
      else if (op.kind === "numeric") body.push({ op: op.op });
    },
    undefinedValue() {
      if (input.undefinedSource.kind !== "helper")
        throw new Error("prepared frame has no accepted canonical undefined");
      body.push(operationCall(input.undefinedSource.target));
    },
  });
  const hydrate = (id: number): Instr[] => {
    const value = plan.values.find((v) => v.id === id)!;
    return [get(0), field(value.param === undefined ? value.spill! : 5 + value.param), set(local(id))];
  };
  const spill = (ids: readonly number[]): Instr[] =>
    ids.flatMap((id) => {
      const value = plan.values.find((v) => v.id === id)!;
      return value.param === undefined ? [get(0), get(local(id)), store(value.spill!)] : [];
    });
  const arms = plan.states.map((state) => {
    const body: Instr[] = state.restore.flatMap(hydrate);
    if (state.resume) {
      body.push(
        get(0),
        field(2),
        constant(2),
        { op: "i32.eq" },
        { op: "if", blockType: empty, then: [get(0), field(4), set(reason), ...k.reject] },
      );
      state.resume(operation(body));
    }
    state.body(operation(body));
    const term = state.terminator;
    if (term.kind === "resolve") k.resolve(term.value, operation(body));
    else if (term.kind === "goto") body.push(...k.cell.write(term.target), { op: "br", depth: 1 });
    else if (term.kind === "branch") {
      term.condition(operation(body));
      body.push(
        { op: "if", blockType: empty, then: k.cell.write(term.whenTrue), else: k.cell.write(term.whenFalse) },
        { op: "br", depth: 1 },
      );
    } else k.suspend(term, operation(body), [get(0), constant(term.next), store(0), ...spill(term.live)]);
    return [
      ...k.cell.read,
      constant(state.id),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: body },
    ] satisfies Instr[];
  });
  const dispatch: Instr[] = [{ op: "loop", blockType: empty, body: [...arms.flat(), { op: "unreachable" }] }];
  return {
    locals,
    body: [
      ...plan.values.filter((v) => v.param !== undefined).flatMap((v) => hydrate(v.id)),
      ...k.prologue,
      buildStandardTryTable(empty, dispatch, [
        { kind: "catch", tagIdx: input.tag, payloadType: ext, body: [set(reason), ...k.reject] },
        ...k.catches,
      ]),
    ],
  };
}
