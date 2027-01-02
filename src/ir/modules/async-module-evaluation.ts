// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9209) Evaluation of a module graph in which a module that others import awaits (§16.2.1.6.1.3), as functions the
 * program shares. `async-module-graph.ts` answers what is known when the program is compiled.
 *
 * Each module has an evaluation home: the promise of its evaluation (the specification has one only for a cycle's root,
 * and no program can tell), and in the home's TDZ slot its progress. That is zero before its start, then its place among
 * the modules started so far (from 1, [[AsyncEvaluationOrder]]) times {@link PLACE}, plus its {@link STATE}. The bit
 * {@link MET} is set only while a search for what is below a deferred import runs.
 *
 * (#9542) A program that defers a module has its graph evaluated here too, awaiting or not: these states tell whether a use
 * of a deferred namespace may evaluate the module.
 */
import {
  IR_DYN_ASYNC_START,
  IR_DYN_PROMISE_FULFILL,
  IR_DYN_PROMISE_REJECT,
  IR_DYN_PROMISE_REJECT_HANDLED,
} from "../../shared/contracts/async-function-helper.js";
import { moduleHelper } from "../../shared/contracts/dynamic-import-helper.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import { emitCoroutineStart } from "../async/generator-closures.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, irVal, type IrFuncRef, type IrGlobalRef, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorAlways } from "../realm/throw-type-error.js";

const DYNAMIC = irDynamic();
const EXTERNREF = { kind: "externref" } as const;
const EXTERNAL = irVal(EXTERNREF);
const I32 = irVal({ kind: "i32" });

/**
 * How far a module has come: `entered` while those it requests start, which is before its own start and has no place;
 * `waiting` for another one; `running` until its body's last `await`.
 */
const STATE = Object.freeze({ unstarted: 0, entered: 1, waiting: 2, running: 3, failed: 4, evaluated: 5 } as const);
type State = keyof typeof STATE;
const STATE_BITS = 7;
const MET = STATE_BITS + 1;
const PLACE = 2 * MET;

/** The source in the symbol of a helper that a program has one of. */
const WHOLE_GRAPH = 0;

/** A module as the others know it: its place in the inventory, which its helper symbols name, and its progress. */
export interface StartableModule {
  readonly source: number;
  readonly evaluation: ModuleBindingGlobal;
  /** The body awaits, so the initializer passes its promise to the `watch` helper. */
  readonly awaits: boolean;
}

/** One that another module requests, with the evaluations of its cycle: how that has come is how its root has. */
export interface RequestedModule extends StartableModule {
  readonly cycle: readonly ModuleBindingGlobal[];
}

/** What `AsyncModuleGraph.reachableFrom` a deferred module, itself first. */
export type DeferredGraph = readonly RequestedModule[];

export interface AsyncModule extends StartableModule {
  readonly isEntry: boolean;
  readonly initializer: IrFuncRef;
  /** `AsyncModuleGraph.requestsOf`, each with the module, or for a deferred one what is below it. */
  readonly requests: readonly (RequestedModule | { readonly deferred: DeferredGraph })[];
  /** `ModuleWait` with the evaluation of the module waited for. */
  readonly waits: readonly { readonly evaluation: ModuleBindingGlobal; readonly inCycle: boolean }[];
}

/** The module an `import.evaluate()` runs. */
export interface EvaluatedModule {
  readonly graph: DeferredGraph;
  readonly namespace: ModuleBindingGlobal;
}

export interface AsyncModulePlan {
  asyncModule(source: number): AsyncModule;
  /** The evaluations of a module's cycle. */
  cycleOf(source: number): readonly ModuleBindingGlobal[];
  asyncModules(): readonly StartableModule[];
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

/** Run `then` where the module of `evaluation` is in one of the states from `first` to `last`. */
function ifModuleIs(
  builder: IrFunctionBuilder,
  evaluation: ModuleBindingGlobal,
  [first, last]: readonly [State, State],
  then: () => void,
): void {
  const current = builder.emitBinary("i32.and", readProgress(builder, evaluation), i32(builder, STATE_BITS), I32);
  const behindFirst = builder.emitBinary("i32.sub", current, i32(builder, STATE[first]), I32);
  emitIf(
    builder,
    builder.emitBinary("i32.le_u", behindFirst, i32(builder, STATE[last] - STATE[first]), irBool()),
    then,
  );
}

const FAILED = ["failed", "failed"] as const;
/** Started and not complete. */
const PENDING = ["waiting", "running"] as const;
/** ~evaluating~ or ~evaluating-async~. */
const EVALUATING = ["entered", "running"] as const;

const isUnstarted = (builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal): IrValueId =>
  builder.emitBinary("i32.lt_s", readProgress(builder, evaluation), i32(builder, PLACE), irBool());

const evaluationPromise = (builder: IrFunctionBuilder, { globalRef, type }: ModuleBindingGlobal): IrValueId =>
  builder.emitGlobalGet(globalRef, type);

/** The error of a failed module. */
function emitEvaluationError(builder: IrFunctionBuilder, evaluation: ModuleBindingGlobal): IrValueId {
  const promise = builder.emitCoerceToExternref(evaluationPromise(builder, evaluation));
  const error = builder.emitCall(irIntrinsicFuncRef("js.object.promise-result"), [promise], EXTERNAL)!;
  return builder.emitBox(error, DYNAMIC);
}

function callModuleHelper(
  builder: IrFunctionBuilder,
  kind: "start" | "search" | "resume" | "advance",
  source: number,
): void {
  builder.emitCall(irRuntimeFuncRef(moduleHelper(kind, source)), [], null);
}

/** Evaluate() of the module `source` (§16.2.1.6.1.3), whose promise it answers. */
export const emitGraphEvaluation = (builder: IrFunctionBuilder, source: number): IrValueId =>
  builder.emitCall(irRuntimeFuncRef(moduleHelper("evaluateGraph", source)), [], DYNAMIC)!;

/**
 * Complete the evaluation, with `error` if it failed. (#11120) Of the modules, only the entry has a promise that the host
 * asks for and that ends a program as an unhandled rejection: an importer gets the error in its own way.
 */
function settle(builder: IrFunctionBuilder, { evaluation, isEntry }: AsyncModule, error?: IrValueId): void {
  setState(builder, evaluation, error === undefined ? "evaluated" : "failed");
  const rejection = isEntry ? IR_DYN_PROMISE_REJECT : IR_DYN_PROMISE_REJECT_HANDLED;
  const helper = error === undefined ? IR_DYN_PROMISE_FULFILL : rejection;
  const value = error ?? builder.emitDynUndefined();
  builder.emitCall(irRuntimeFuncRef(helper), [evaluationPromise(builder, evaluation), value], null);
}

/** Run `body` and complete the evaluation with what it throws. */
function settlingErrors(builder: IrFunctionBuilder, module: AsyncModule, body: () => void): void {
  const payloadSlot = builder.declareSlot("__evaluation_error", EXTERNREF);
  const caught = (): void => settle(builder, module, builder.emitSlotReadAs(payloadSlot, DYNAMIC));
  builder.emitTry({
    body: builder.collectBodyInstrs(body),
    catchClause: { payloadSlot, body: builder.collectBodyInstrs(caught) },
  });
}

/** Start the module `source` and those it needs, and answer the promise of its cycle's root, the member that started last. */
export const liftGraphEvaluation = (
  host: LiftedFunctionHost,
  source: number,
  cycle: readonly ModuleBindingGlobal[],
): IrFuncRef =>
  liftFunction(host, "__evaluate_graph", [], [DYNAMIC], (builder) => {
    callModuleHelper(builder, "start", source);
    const last = builder.declareSlot("__last_progress", { kind: "i32" });
    const promise = builder.declareSlot("__root_promise", EXTERNREF);
    for (const member of cycle) {
      const progress = readProgress(builder, member);
      emitIf(builder, builder.emitBinary("i32.gt_s", progress, builder.emitSlotRead(last), irBool()), () => {
        builder.emitSlotWrite(last, progress);
        builder.emitSlotWrite(promise, evaluationPromise(builder, member));
      });
    }
    return [builder.emitSlotReadAs(promise, DYNAMIC)];
  });

/**
 * (#9542) The search of ReadyForSyncExecution and GatherAsynchronousTransitiveDependencies: mark the module, and where its
 * evaluation has not begun and it does not await, all that it requests.
 */
export const liftModuleSearch = (host: LiftedFunctionHost, { evaluation, awaits, requests }: AsyncModule): IrFuncRef =>
  liftFunction(host, "__search_module", [], [], (builder) => {
    const progress = readProgress(builder, evaluation);
    const unmet = builder.emitUnary(
      "i32.eqz",
      builder.emitBinary("i32.and", progress, i32(builder, MET), I32),
      irBool(),
    );
    emitIf(builder, unmet, () => {
      builder.emitGlobalSet(evaluation.tdzGlobalRef!, builder.emitBinary("i32.or", progress, i32(builder, MET), I32));
      if (awaits) return;
      emitIf(builder, builder.emitUnary("i32.eqz", progress, irBool()), () => {
        for (const request of requests)
          callModuleHelper(builder, "search", ("deferred" in request ? request.deferred[0]! : request).source);
      });
    });
    return [];
  });

/** Search from the first module of `graph`, and call `visit` for each it met, all marks removed. */
function forEachMet(
  builder: IrFunctionBuilder,
  graph: DeferredGraph,
  visit: (module: DeferredGraph[number]) => void,
): void {
  callModuleHelper(builder, "search", graph[0]!.source);
  const met = graph.map(({ evaluation }, index) => {
    const slot = builder.declareSlot(`__met_${index}`, { kind: "i32" });
    const progress = readProgress(builder, evaluation);
    builder.emitSlotWrite(slot, builder.emitBinary("i32.and", progress, i32(builder, MET), I32));
    builder.emitGlobalSet(evaluation.tdzGlobalRef!, builder.emitBinary("i32.and", progress, i32(builder, ~MET), I32));
    return slot;
  });
  graph.forEach((module, index) => {
    const isMet = builder.emitBinary("i32.ne", builder.emitSlotRead(met[index]!), i32(builder, 0), irBool());
    emitIf(builder, isMet, () => visit(module));
  });
}

/** (#9542) Evaluate what an `import.defer()` has to wait for below the first module of `graph`, then `wait` for each. */
export function emitDeferredEvaluations(
  builder: IrFunctionBuilder,
  graph: DeferredGraph,
  wait: (promise: IrValueId) => void,
): void {
  const promises = new Map(graph.map(({ source }) => [source, builder.declareSlot(`__deferred_${source}`, EXTERNREF)]));
  forEachMet(builder, graph, ({ source, evaluation, awaits }) =>
    ifModuleIs(builder, evaluation, awaits ? ["unstarted", "failed"] : EVALUATING, () =>
      builder.emitSlotWrite(promises.get(source)!, emitGraphEvaluation(builder, source)),
    ),
  );
  for (const slot of promises.values())
    emitIf(
      builder,
      builder.emitRefIsNull(builder.emitSlotRead(slot)),
      () => {},
      () => wait(builder.emitSlotReadAs(slot, DYNAMIC)),
    );
}

/**
 * (#9542) EvaluateSync for a use of a deferred namespace: a TypeError unless the module is ready for it
 * (ReadyForSyncExecution), then its evaluation, whose error is thrown at every use, and its namespace object.
 */
export const liftSyncEvaluation = (host: LiftedFunctionHost, { graph, namespace }: EvaluatedModule): IrFuncRef =>
  liftFunction(host, "__evaluated_namespace", [], [DYNAMIC], (builder) => {
    const refuse = (): void =>
      emitThrowTypeErrorAlways(builder, "The deferred module is still being evaluated", REALM_TYPE_ERROR);
    forEachMet(builder, graph, ({ evaluation, awaits, cycle }) => {
      for (const member of cycle) ifModuleIs(builder, member, EVALUATING, refuse);
      if (awaits) ifModuleIs(builder, evaluation, ["unstarted", "unstarted"], refuse);
    });
    const { source, evaluation } = graph[0]!;
    emitGraphEvaluation(builder, source);
    ifModuleIs(builder, evaluation, FAILED, () => builder.emitThrow(emitEvaluationError(builder, evaluation)));
    return [builder.emitGlobalGet(namespace.globalRef, namespace.type)];
  });

const emitStartedCount = (builder: IrFunctionBuilder): IrValueId =>
  builder.emitCall(irRuntimeFuncRef(moduleHelper("started", WHOLE_GRAPH)), [], I32)!;

/** How many modules have started. */
export const liftStartedCount = (host: LiftedFunctionHost, modules: readonly StartableModule[]) =>
  liftFunction(host, "__started_modules", [], [I32], (builder) => [
    modules.reduce(
      (count, { evaluation }) => builder.emitBinary("i32.sub", count, isUnstarted(builder, evaluation), I32),
      i32(builder, modules.length),
    ),
  ]);

/** InnerModuleEvaluation (§16.2.1.6.1.3.1), unless it has begun: the module starts after those it requests. */
export const liftModuleStart = (host: LiftedFunctionHost, module: AsyncModule): IrFuncRef =>
  liftFunction(host, "__start_module", [], [], (builder) => {
    const { source, evaluation, requests } = module;
    emitIf(builder, builder.emitUnary("i32.eqz", readProgress(builder, evaluation), irBool()), () => {
      if (requests.length > 0) {
        setState(builder, evaluation, "entered");
        builder.emitCall(liftRequestsStart(host, module), [], null);
      }
      const promise = builder.emitCall(irIntrinsicFuncRef("js.object.create-promise"), [], EXTERNAL)!;
      builder.emitGlobalSet(evaluation.globalRef, builder.emitBox(promise, DYNAMIC));
      const place = builder.emitBinary("i32.add", emitStartedCount(builder), i32(builder, 1), I32);
      builder.emitGlobalSet(evaluation.tdzGlobalRef!, builder.emitBinary("i32.mul", place, i32(builder, PLACE), I32));
      setState(builder, evaluation, "waiting");
      callModuleHelper(builder, "resume", source);
    });
    return [];
  });

/** Start what a module requests, up to one that has failed: the module then fails as it resumes. */
const liftRequestsStart = (host: LiftedFunctionHost, { requests }: AsyncModule): IrFuncRef =>
  liftFunction(host, "__start_requests", [], [], (builder) => {
    const start = ({ source, cycle }: RequestedModule): void => {
      callModuleHelper(builder, "start", source);
      for (const member of cycle) ifModuleIs(builder, member, FAILED, () => builder.emitEarlyReturn(null));
    };
    for (const request of requests) {
      if ("deferred" in request) forEachMet(builder, request.deferred, (module) => module.awaits && start(module));
      else start(request);
    }
    return [];
  });

/** Run a waiting module if those it waits for have completed, or fail it with the error of one that failed. */
export const liftModuleResume = (host: LiftedFunctionHost, module: AsyncModule): IrFuncRef =>
  liftFunction(host, "__resume_module", [], [], (builder) => {
    const { evaluation, initializer, awaits, waits } = module;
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
      ifModuleIs(builder, other, FAILED, () => {
        settle(builder, module, emitEvaluationError(builder, other));
        builder.emitEarlyReturn(null);
      }),
    );
    forEachWait((other) => ifModuleIs(builder, other, PENDING, () => builder.emitEarlyReturn(null)));
    setState(builder, evaluation, "running");
    settlingErrors(builder, module, () => {
      builder.emitCall(initializer, [], null);
      if (!awaits) settle(builder, module);
    });
    return [];
  });

/** ExecuteAsyncModule's reactions (§16.2.1.6.1.3.2 steps 4-7) to the promise of the module's body. */
export function liftModuleWatch(host: LiftedFunctionHost, module: AsyncModule): IrFuncRef {
  const parameter = [["body", DYNAMIC]] as const;
  const steps = liftFunction(host, "__watch_module_steps", parameter, [DYNAMIC], (builder, [body]) => {
    builder.setFuncKind("generator");
    emitCoroutineStart(builder);
    settlingErrors(builder, module, () => {
      builder.emitGenYield(body!);
      settle(builder, module);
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
export const liftModulesAdvance = (host: LiftedFunctionHost, modules: readonly StartableModule[]): IrFuncRef =>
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
