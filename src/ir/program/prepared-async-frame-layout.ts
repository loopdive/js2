// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrType } from "../core/types.js";
import { irTypeEquals, irTypeIsBoolean } from "../core/types.js";
import { PLAN_FUNC_KIND, type IrAsyncPlan } from "../core/async-plan.js";
import type { ValType } from "../../wasm/model/instructions.js";
import { assertIrAsyncPlan } from "../analysis/async-plan.js";
import {
  assertPreparedIrAsyncRuntimeCurrent,
  preparedIrAsyncFrameCapabilityFailure,
} from "../runtime/async-attachment.js";
import type { CurrentPreparedIrAsyncRuntime } from "../runtime/contracts/prepared.js";
import { irCallableBindingKey, irUnitCallableBindingId, irUnitFuncRef } from "../core/callable-bindings.js";
import { preparedIrCallableSignature } from "./abi-signatures.js";
import { ext } from "../../shared/contracts/frame-auxiliaries.js";
import { callablePlanAbiMismatch } from "./callable-results.js";
import { preparedIrDataMismatch } from "./data.js";
import { preparedHostAsyncDynamicCarrier } from "./host-async-dynamic.js";
import type { PreparedIrAbiEntry } from "./prepared-contracts.js";
import type {
  PreparedFrameInput,
  FrameField,
  FrameValue,
  PreparedAsyncFrameCallable,
  PreparedFrameOutcome,
} from "./prepared-async-frame-contracts.js";
const i32: ValType = { kind: "i32" };

export class FrameGap extends Error {
  constructor(
    message: string,
    readonly stateId?: number,
    readonly valueId?: number,
  ) {
    super(message);
  }
}

export function gap(detail: string, stateId?: number, valueId?: number): never {
  throw new FrameGap(detail, stateId, valueId);
}

/** Runs a frame planner; a frame gap becomes the planner's `unsupported` outcome, any other error propagates. */
export function frameOutcome<P, F extends string>(
  input: PreparedFrameInput,
  feature: F,
  plan: () => P,
): PreparedFrameOutcome<P, F> {
  try {
    return { kind: "planned", plan: plan() };
  } catch (error) {
    if (!(error instanceof FrameGap)) throw error;
    return {
      kind: "unsupported",
      unitId: input.fn.unitId,
      feature,
      detail: error.message,
      ...(error.stateId === undefined ? {} : { stateId: error.stateId }),
      ...(error.valueId === undefined ? {} : { valueId: error.valueId }),
    };
  }
}

/** The adapter's kind-only conversions cannot preserve branded/unsigned domains: a frame holds plain scalars. */
const isFrameScalar = (type: IrType): type is Extract<IrType, { kind: "val" }> =>
  type.kind === "val" &&
  !type.typeRef &&
  type.signed !== false &&
  ["i32", "i64", "f32", "f64", "externref"].includes(type.val.kind) &&
  Reflect.ownKeys(type.val).every((key) => key === "kind");

/**
 * (#8125) What a native frame holds: a plain scalar, or a Boolean on its `i32` carrier. The brand is erasable
 * (`boolean-brand.ts`), and a frame value meets a conversion only at a suspend, a resume or a completion, whose
 * carriers are never a Boolean, so the `i32` keeps its 0/1 domain.
 */
export const isNativeFrameValue = (type: IrType): type is Extract<IrType, { kind: "val" }> =>
  isFrameScalar(type) || irTypeIsBoolean(type);

export function scalar(type: IrType, where: string, mode: "host" | "native"): ValType {
  const dynamic = mode === "host" ? preparedHostAsyncDynamicCarrier(type) : undefined;
  if (dynamic) return dynamic;
  const held = mode === "native" ? isNativeFrameValue : isFrameScalar;
  if (!held(type)) return gap(`${where} requires an unsupported scalar/domain mapping`);
  return { ...type.val };
}

export function abiCallable(entry: PreparedIrAbiEntry): Extract<PreparedIrAbiEntry["contract"], { kind: "callable" }> {
  const contract = entry.contract;
  if (
    contract.kind !== "callable" ||
    entry.plan.intent.kind !== "callable" ||
    entry.plan.structuralReferenceKey !== irCallableBindingKey(contract.ref.binding) ||
    preparedIrDataMismatch(entry.plan.intent.signature, preparedIrCallableSignature(contract.params, contract.results))
  )
    return gap(`callable ABI contract mismatch for ${entry.plan.displayName}`);
  return contract;
}

export function authenticatedRuntime(
  input: PreparedFrameInput,
  mode: "host" | "native",
  kind: IrAsyncPlan["kind"],
): CurrentPreparedIrAsyncRuntime {
  const { fn } = input;
  if (mode === "host" ? input.backend !== "wasmgc" || input.target !== "host" : input.target !== "standalone")
    gap(`async frames do not support ${input.backend}:${input.target}`);
  const runtime = assertPreparedIrAsyncRuntimeCurrent(fn.unitId, fn.name, fn.asyncPlan, fn.asyncRuntime);
  assertIrAsyncPlan(runtime.plan);
  if (
    runtime.kind !== (mode === "host" ? "host-wasmgc" : "standalone-native-wasmgc") ||
    runtime.plan.kind !== kind ||
    fn.funcKind !== PLAN_FUNC_KIND[kind] ||
    runtime.plan.entry !== 0 ||
    (runtime.plan.handlers.length && kind !== "generator") ||
    !runtime.plan.states.length ||
    runtime.states.length !== runtime.plan.states.length
  )
    gap("unsupported async state graph or handlers");
  const missing = preparedIrAsyncFrameCapabilityFailure(runtime);
  if (missing) gap(missing);
  if (
    fn.params.length !== runtime.plan.params.length ||
    fn.params.some((p, index) => {
      const expected = runtime.plan.params[index]!;
      return p.value !== expected.value || !irTypeEquals(p.type, expected.type);
    })
  )
    gap("physical function parameter mapping differs from the semantic plan");
  return runtime;
}

/** The fixed prefix, the parameters and the spills; an async planner appends its result with `withResultField`. */
export function frameLayout(runtime: CurrentPreparedIrAsyncRuntime, mode: "host" | "native") {
  const semantic = runtime.plan;
  const fields = ["state", "sent", "mode", "abrupt", "error"].map((name, index) => ({
    name,
    type: index === 0 || index === 2 ? i32 : ext,
    mutable: true,
  }));
  const params = new Map(semantic.params.map((p, index) => [Number(p.value), index]));
  for (const [index, p] of semantic.params.entries())
    fields.push({
      name: `param_${index}`,
      type: scalar(p.type, `parameter ${index}`, mode),
      mutable: false,
    });
  const spills = new Map<number, number>();
  for (const spill of semantic.spills) {
    if (spill.storage !== "ssa" && spill.storage !== "slot")
      gap(`spill ${spill.value} requires ${spill.storage} semantics`);
    if (params.has(Number(spill.value))) continue;
    if (scalar(spill.type, `spill ${spill.value}`, mode).kind === "f32")
      gap(`spill ${spill.value} has no f32 frame default`);
    spills.set(Number(spill.value), fields.length);
    fields.push({
      name: `spill_${spill.value}`,
      type: scalar(spill.type, `spill ${spill.value}`, mode),
      mutable: true,
    });
  }
  const values: FrameValue[] = semantic.values.map((value) => ({
    id: Number(value.value),
    type: scalar(value.type, `value ${value.value}`, mode),
    ...(params.has(Number(value.value)) ? { param: params.get(Number(value.value))! } : {}),
    ...(spills.has(Number(value.value)) ? { spill: spills.get(Number(value.value))! } : {}),
  }));
  return { fields, values };
}

/** An async frame's last field holds its Promise; `type` is the planner's carrier for it. */
export function withResultField<T extends FrameField["type"]>(layout: ReturnType<typeof frameLayout>, type: T) {
  return {
    fields: [...layout.fields, { name: "result", type, mutable: true }],
    values: layout.values,
    resultField: layout.fields.length,
  };
}

export function primary(
  input: PreparedFrameInput,
  runtime: CurrentPreparedIrAsyncRuntime,
  mode: "host" | "native",
): PreparedAsyncFrameCallable {
  const bindingId = irUnitCallableBindingId(input.fn.unitId);
  const own = input.abiEntries.find((row) => row.plan.id === bindingId);
  if (!own || own.plan.slotPolicy !== "required" || own.plan.slotSpace !== "function")
    return gap("missing primary callable ABI");
  const contract = abiCallable(own);
  const result = runtime.plan.kind === "generator" ? "generator" : "Promise";
  if (
    contract.ref.binding.kind !== "unit" ||
    contract.ref.binding.unitId !== input.fn.unitId ||
    contract.params.length !== input.fn.params.length ||
    contract.params.some((p, i) => !irTypeEquals(p, input.fn.params[i]!.type)) ||
    callablePlanAbiMismatch(contract, runtime.plan) ||
    contract.results.length !== 1 ||
    scalar(contract.results[0]!, `primary ${result} result`, mode).kind !== "externref"
  )
    return gap(`primary callable ABI is not the exact ${result} signature`);
  return {
    reference: irUnitFuncRef(input.fn),
    bindingId,
    entry: own.plan,
    params: contract.params.map((p) => scalar(p, "primary parameter", mode)),
    results: [ext],
  };
}
