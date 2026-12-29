// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9540) The async context: one value that code sets (`__js2wasm_async_context`) and that each job of a promise finds as it
 * was when its reaction was made, as with V8's continuation-preserved embedder data. Node's `AsyncLocalStorage` keeps its
 * stores in it. A realm record holds the current one; what waits for a job holds its own after the four job fields. Only a
 * program that names the entry has any of this.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { promiseHook } from "./dynamic-host-callbacks.js";
import { argumentOf, attempt, realmRecord, setElement, vectorOf } from "./dynamic-realm-calls.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { carried } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The realm's record, whose one element is the current context, and that context. */
function currentContext(b: ObjectStaticBuilders, instr: IrInstr) {
  const [absent, record] = [b.fresh(), b.fresh()];
  const context = argumentOf(b, record, 0);
  return {
    record,
    context: context.value,
    instrs: [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...realmRecord(b, "js.object.async-context", [absent], record),
      ...context.instrs,
    ],
  };
}

/** The legalized `__js2wasm_async_context(context)`, which answers the one before. Without promises nothing carries it. */
export function exchangeAsyncContext(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  if (!holdsFamily(b.program, "promise")) return [b.intrinsic(instr, "js.value.undefined", [], instr.result!)];
  const { record, context, instrs } = currentContext(b, instr);
  return [...instrs, ...setElement(b, record, 0, instr.args[0]!), carried(context, instr.result!)];
}

/** Where a holder has its context: after the four elements that a reaction and a thenable job have. */
const CONTEXT = 4;
type Elements = readonly [IrValueId, IrValueId, IrValueId, IrValueId];

/** The vector of `elements` and the current context, which something runs in later ({@link inContextOf}). */
export function withContext(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  elements: Elements,
  result: IrValueId,
  derived?: IrValueId,
): IrInstr[] {
  const values = [...elements];
  const current = b.program.objects.carriesAsyncContext ? currentContext(b, instr) : undefined;
  if (current) values.push(current.context);
  if (derived !== undefined && b.program.objects.tracksPromiseHooks) values.push(derived);
  return [...(current?.instrs ?? []), ...vectorOf(b, values, result)];
}

/** `body` in the context of `holder` ({@link withContext}); then the one before is back, also where `body` throws. */
export function inContextOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  holder: IrValueId,
  job: IrInstr[],
  kind: "reaction" | "thenable",
): IrInstr[] {
  const { carriesAsyncContext, tracksPromiseHooks } = b.program.objects;
  // A thenable already carries its target. A reaction keeps its derived promise after its optional context.
  const body = tracksPromiseHooks
    ? observedJob(b, instr, holder, kind === "thenable" ? 1 : CONTEXT + (carriesAsyncContext ? 1 : 0), job)
    : job;
  if (!carriesAsyncContext) return body;
  const own = argumentOf(b, holder, CONTEXT);
  const { record, context, instrs } = currentContext(b, instr);
  const restore = () => setElement(b, record, 0, context);
  return [
    ...own.instrs,
    ...instrs,
    ...setElement(b, record, 0, own.value),
    ...withCleanup(b, "async context error", body, restore),
  ];
}

function observedJob(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  holder: IrValueId,
  index: number,
  body: IrInstr[],
): IrInstr[] {
  const promise = argumentOf(b, holder, index);
  const after = () => promiseHook(b, instr, "after", promise.value);
  return [
    ...promise.instrs,
    ...promiseHook(b, instr, "before", promise.value),
    ...withCleanup(b, "promise job error", body, after),
  ];
}

/** Each cleanup runs once, even when a user-defined resolving function throws. */
function withCleanup(b: ObjectStaticBuilders, name: string, body: IrInstr[], cleanup: () => IrInstr[]): IrInstr[] {
  return [
    attempt(b, name, body, (error) => [...cleanup(), { kind: "throw", value: error, result: null, resultType: null }]),
    ...cleanup(),
  ];
}
