// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9209) Evaluation of a module graph in which a module that others import awaits (§16.2.1.6.1.3), as functions the
 * program shares. `async-module-graph.ts` answers what is known when the program is compiled.
 *
 * Each module has an evaluation home: the promise of its evaluation (the specification has one only for a cycle's root,
 * and no program can tell), and in the home's TDZ slot its progress. That is zero before its start, then its place among
 * the modules started so far (from 1, [[AsyncEvaluationOrder]]) times {@link PLACE}, plus its {@link STATE}.
 */
import {
  IR_DYN_ASYNC_START,
  IR_DYN_PROMISE_FULFILL,
  IR_DYN_PROMISE_REJECT,
} from "../../shared/contracts/async-function-helper.js";
import { moduleHelper } from "../../shared/contracts/dynamic-import-helper.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import { emitCoroutineStart } from "../async/generator-closures.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, irVal, type IrFuncRef, type IrGlobalRef, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";

const DYNAMIC = irDynamic();
const EXTERNAL = irVal({ kind: "externref" });
const I32 = irVal({ kind: "i32" });

/** How far a started module has come: `waiting` for another one, `running` until its body's last `await`. */
const STATE = Object.freeze({ waiting: 1, running: 2, evaluated: 3, failed: 4 } as const);
type State = keyof typeof STATE;
const STATE_BITS = 7;
const PLACE = STATE_BITS + 1;

/** The source in the symbol of a helper that a program has one of. */
const WHOLE_GRAPH = 0;

export interface AsyncModule {
  /** The module's place in the inventory, which its helper symbols name. */
  readonly source: number;
  readonly evaluation: ModuleBindingGlobal;
  readonly initializer: IrFuncRef;
  /** The body awaits, so the initializer passes its promise to the `watch` helper. */
  readonly awaits: boolean;
  /** `ModuleWait` with the evaluation of the module waited for. */
  readonly waits: readonly { readonly evaluation: ModuleBindingGlobal; readonly inCycle: boolean }[];
}

/** An evaluation of the graph from one module. */
export interface GraphEvaluation {
  /** `AsyncModuleGraph.orderFrom`. */
  readonly order: readonly Pick<AsyncModule, "source" | "evaluation">[];
  /** The evaluations of the module's cycle. */
  readonly cycle: readonly ModuleBindingGlobal[];
}

export interface AsyncModulePlan {
  asyncModule(source: number): AsyncModule;
  graphEvaluation(source: number): GraphEvaluation;
  asyncModules(): readonly Pick<AsyncModule, "source" | "evaluation">[];
}

/** What a module's initializer knows of the graph. */
export interface AsyncModuleInit {
  readonly source: number;
  readonly evaluation: ModuleBindingGlobal;
  /** The entry's, which starts the graph: the globals that are `undefined` until a statement stores into them. */
  readonly hoisted?: readonly IrGlobalRef[];
}

const i32 = (builder: IrFunctionBuilder, value: number): IrValueId => builder.emitConst({ kind: "i32", value }, I32);

const readProgress = (builder: IrFunctionBuilder, { tdzGlobalRef }: ModuleBindingGlobal): IrValueId =>
  builder.emitGlobalGet(tdzGlobalRef!, I32);

/** Give the module of `evaluation`, whose place is known, a new state. */
function setState(builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal, state: State): void {
  const place = builder.emitBinary("i32.and", readProgress(builder, evaluation), i32(builder, ~STATE_BITS), I32);
  const progress = builder.emitBinary("i32.or", place, i32(builder, STATE[state]), I32);
  builder.emitGlobalSet(evaluation.tdzGlobalRef!, progress);
}

function emitIf(builder: IrFunctionBuilder, cond: IrValueId, then: () => void, otherwise: () => void = () => {}): void {
  builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(then), else: builder.collectBodyInstrs(otherwise) });
}

/** Run `then` where the module of `evaluation` is in `state`. */
function ifModuleIs(builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal, state: State, then: () => void): void {
  const current = builder.emitBinary("i32.and", readProgress(builder, evaluation), i32(builder, STATE_BITS), I32);
  emitIf(builder, builder.emitBinary("i32.eq", current, i32(builder, STATE[state]), irBool()), then);
}

const isUnstarted = (builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal): IrValueId =>
  builder.emitUnary("i32.eqz", readProgress(builder, evaluation), irBool());

const evaluationPromise = (builder: IrFunctionBuilder, { globalRef, type }: ModuleBindingGlobal): IrValueId =>
  builder.emitGlobalGet(globalRef, type);

/** The error of a failed module. */
function emitEvaluationError(builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal): IrValueId {
  const promise = builder.emitCoerceToExternref(evaluationPromise(builder, evaluation));
  const error = builder.emitCall(irIntrinsicFuncRef("js.object.promise-result"), [promise], EXTERNAL)!;
  return builder.emitBox(error, DYNAMIC);
}

function callModuleHelper(builder: IrFunctionBuilder, kind: "start" | "resume" | "advance", source: number): void {
  builder.emitCall(irRuntimeFuncRef(moduleHelper(kind, source)), [], null);
}

/** Evaluate() of the module `source` (§16.2.1.6.1.3), whose promise it answers. */
export const emitGraphEvaluation = (builder: IrFunctionBuilder, source: number): IrValueId =>
  builder.emitCall(irRuntimeFuncRef(moduleHelper("evaluateGraph", source)), [], DYNAMIC)!;

/** Complete the evaluation, with `error` if it failed. */
function settle(builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal, error?: IrValueId): void {
  setState(builder, evaluation, error === undefined ? "evaluated" : "failed");
  const helper = error === undefined ? IR_DYN_PROMISE_FULFILL : IR_DYN_PROMISE_REJECT;
  const value = error ?? builder.emitDynUndefined();
  builder.emitCall(irRuntimeFuncRef(helper), [evaluationPromise(builder, evaluation), value], null);
}

/** Run `body` and complete the evaluation with what it throws. */
function settlingErrors(builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal, body: () => void): void {
  const payloadSlot = builder.declareSlot("__evaluation_error", { kind: "externref" });
  const caught = (): void => settle(builder, evaluation, builder.emitSlotReadAs(payloadSlot, DYNAMIC));
  builder.emitTry({
    body: builder.collectBodyInstrs(body),
    catchClause: { payloadSlot, body: builder.collectBodyInstrs(caught) },
  });
}

/**
 * Start the modules an evaluation needs, up to one that has failed: its promise, which is rejected, is the answer then.
 * Else that is the promise of the cycle's root, the member that started last.
 */
export const liftGraphEvaluation = (host: LiftedFunctionHost, { order, cycle }: GraphEvaluation): IrFuncRef =>
  liftFunction(host, "__evaluate_graph", [], [DYNAMIC], (builder) => {
    for (const { source, evaluation } of order) {
      callModuleHelper(builder, "start", source);
      ifModuleIs(builder, evaluation, "failed", () => builder.emitEarlyReturn(evaluationPromise(builder, evaluation)));
    }
    const last = builder.declareSlot("__last_progress", { kind: "i32" });
    const promise = builder.declareSlot("__root_promise", { kind: "externref" });
    for (const member of cycle) {
      const progress = readProgress(builder, member);
      emitIf(builder, builder.emitBinary("i32.gt_s", progress, builder.emitSlotRead(last), irBool()), () => {
        builder.emitSlotWrite(last, progress);
        builder.emitSlotWrite(promise, evaluationPromise(builder, member));
      });
    }
    return [builder.emitSlotReadAs(promise, DYNAMIC)];
  });

const emitStartedCount = (builder: IrFunctionBuilder): IrValueId =>
  builder.emitCall(irRuntimeFuncRef(moduleHelper("started", WHOLE_GRAPH)), [], I32)!;

/** How many modules have started. */
export const liftStartedCount = (host: LiftedFunctionHost, modules: readonly Pick<AsyncModule, "evaluation">[]) =>
  liftFunction(host, "__started_modules", [], [I32], (builder) => [
    modules.reduce(
      (count, { evaluation }) => builder.emitBinary("i32.sub", count, isUnstarted(builder, evaluation), I32),
      i32(builder, modules.length),
    ),
  ]);

/** InnerModuleEvaluation of one module after those it requests (steps 5-10, 12-13), unless it has started. */
export const liftModuleStart = (host: LiftedFunctionHost, { source, evaluation }: AsyncModule): IrFuncRef =>
  liftFunction(host, "__start_module", [], [], (builder) => {
    emitIf(builder, isUnstarted(builder, evaluation), () => {
      const promise = builder.emitCall(irIntrinsicFuncRef("js.object.create-promise"), [], EXTERNAL)!;
      builder.emitGlobalSet(evaluation.globalRef, builder.emitBox(promise, DYNAMIC));
      const place = builder.emitBinary("i32.add", emitStartedCount(builder), i32(builder, 1), I32);
      builder.emitGlobalSet(evaluation.tdzGlobalRef!, builder.emitBinary("i32.mul", place, i32(builder, PLACE), I32));
      setState(builder, evaluation, "waiting");
      callModuleHelper(builder, "resume", source);
    });
    return [];
  });

/** Run a waiting module if those it waits for have completed, or fail it with the error of one that failed. */
export const liftModuleResume = (
  host: LiftedFunctionHost,
  { evaluation, initializer, awaits, waits }: AsyncModule,
): IrFuncRef =>
  liftFunction(host, "__resume_module", [], [], (builder) => {
    const forEachWait = (visit: (other: ModuleBindingGlobal) => void): void => {
      for (const { evaluation: other, inCycle } of waits) {
        if (!inCycle) visit(other);
        else {
          const [theirs, own] = [readProgress(builder, other), readProgress(builder, evaluation)];
          emitIf(builder, builder.emitBinary("i32.lt_s", theirs, own, irBool()), () => visit(other));
        }
      }
    };
    forEachWait((other) =>
      ifModuleIs(builder, other, "failed", () => {
        settle(builder, evaluation, emitEvaluationError(builder, other));
        builder.emitEarlyReturn(null);
      }),
    );
    forEachWait((other) => {
      for (const pending of ["waiting", "running"] as const)
        ifModuleIs(builder, other, pending, () => builder.emitEarlyReturn(null));
    });
    setState(builder, evaluation, "running");
    settlingErrors(builder, evaluation, () => {
      builder.emitCall(initializer, [], null);
      if (!awaits) settle(builder, evaluation);
    });
    return [];
  });

/** ExecuteAsyncModule's reactions (§16.2.1.6.1.3.2 steps 4-7) to the promise of the module's body. */
export function liftModuleWatch(host: LiftedFunctionHost, { evaluation }: AsyncModule): IrFuncRef {
  const parameter = [["body", DYNAMIC]] as const;
  const steps = liftFunction(host, "__watch_module_steps", parameter, [DYNAMIC], (builder, [body]) => {
    builder.setFuncKind("generator");
    emitCoroutineStart(builder);
    settlingErrors(builder, evaluation, () => {
      builder.emitGenYield(body!);
      settle(builder, evaluation);
    });
    callModuleHelper(builder, "advance", WHOLE_GRAPH);
    return [builder.emitDynUndefined()];
  });
  return liftFunction(host, "__watch_module", parameter, [], (builder, args) => {
    const coroutine = builder.emitCall(steps, args, DYNAMIC)!;
    builder.emitCall(irRuntimeFuncRef(IR_DYN_ASYNC_START), [coroutine], DYNAMIC);
    return [];
  });
}

/**
 * AsyncModuleExecutionFulfilled and AsyncModuleExecutionRejected (§16.2.1.6.1.3.4-5) of a module that has just completed:
 * one pass, in the order in which the modules started, reaches each that waited for it, also through another one.
 */
export const liftModulesAdvance = (
  host: LiftedFunctionHost,
  modules: readonly Pick<AsyncModule, "source" | "evaluation">[],
): IrFuncRef =>
  liftFunction(host, "__advance_modules", [], [], (builder) => {
    const next = builder.declareSlot("__next_waiting", { kind: "i32" });
    const place = (): IrValueId => builder.emitSlotRead(next);
    const started = builder.emitBinary("i32.mul", emitStartedCount(builder), i32(builder, PLACE), I32);
    const last = builder.emitBinary("i32.add", started, i32(builder, STATE.waiting), I32);
    builder.emitSlotWrite(next, i32(builder, PLACE + STATE.waiting));
    let condValue: IrValueId | undefined;
    const cond = builder.collectBodyInstrs(() => {
      condValue = builder.emitBinary("i32.le_s", place(), last, irBool());
    });
    const body = builder.collectBodyInstrs(() => {
      for (const { source, evaluation } of modules) {
        const isNext = builder.emitBinary("i32.eq", readProgress(builder, evaluation), place(), irBool());
        emitIf(builder, isNext, () => callModuleHelper(builder, "resume", source));
      }
      builder.emitSlotWrite(next, builder.emitBinary("i32.add", place(), i32(builder, PLACE), I32));
    });
    builder.emitWhileLoop({ cond, condValue: condValue!, body });
    return [];
  });

/**
 * Lower a module's initializer. The body's promise, where `body` answers one, goes to the module's watcher. The entry's
 * initializer is called twice: the program's start calls it to evaluate the graph, and that calls it for the body, once
 * the modules it requests have completed.
 */
export function lowerAsyncModuleInit(
  builder: IrFunctionBuilder,
  { source, evaluation, hoisted }: AsyncModuleInit,
  {
    instantiate,
    runStartup,
    body,
  }: {
    readonly instantiate: () => void;
    readonly runStartup: (evaluate: () => IrValueId) => void;
    readonly body: () => IrValueId | undefined;
  },
): void {
  const run = (): void => {
    const promise = body();
    if (promise !== undefined) builder.emitCall(irRuntimeFuncRef(moduleHelper("watch", source)), [promise], null);
  };
  if (hoisted === undefined) {
    instantiate();
    run();
    return;
  }
  const start = (): void => {
    const absent = builder.emitDynUndefined();
    for (const global of hoisted) builder.emitGlobalSet(global, absent);
    instantiate();
    runStartup(() => emitGraphEvaluation(builder, source));
  };
  emitIf(builder, isUnstarted(builder, evaluation), start, run);
}
