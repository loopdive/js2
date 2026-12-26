// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7106) `<module-init>` lowering under the shared chunk budget.
 *
 * Legacy emits a large module initializer as private `[] -> []` helpers so no
 * single Wasm body outgrows what an optimizing compiler handles in linear time
 * (`src/shared/module-init-chunk-plan.ts`, #4376).  The IR lowers the same
 * plan the same way: every planned chunk becomes one derived IR function and
 * `<module-init>` calls them through the planner's bounded dispatch tree.
 *
 * Splitting at complete top-level statements is sound for the IR because no
 * value crosses a chunk: integration binds every top-level declaration of a
 * claimed initializer to a module global (`buildModuleBindingsMap` refuses one
 * without legacy storage), and a statement's own temporaries stay inside it.
 */
import { ts } from "../../ts-api.js";
import { suspendsAtAwait } from "../async/generator-selection.js";
import { IR_DYN_ASYNC_OUTCOME } from "../../shared/contracts/async-function-helper.js";
import { completesWithUndefined } from "../eval/eval-completion.js";
import { throwRealmError } from "../functions/function-object-lowering.js";
import { IrFunctionBuilder } from "../builder.js";
import {
  emitFunctionDeclarationValues,
  functionName,
  type FunctionDeclarationValue,
  type FunctionValueHost,
} from "../functions/function-declaration-values.js";
import { emitFreezeBuiltIns } from "../realm/compiler-calls.js";
import { setEvalGlobalVar } from "../eval/literal-dynamic-code-lowering.js";
import { disposing, opensResources, type DisposalContext } from "../dynamic/dynamic-disposal.js";
import { emitRealmBuiltinCaller } from "../realm/realm-builtin-caller.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { REALM_DRAIN_JOBS_HELPER, REALM_DRAIN_LAST_JOBS_HELPER } from "../program/dynamic-realm-calls.js";
import { endTdz } from "../realm/throw-reference-error.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import { type AsyncModuleInit, lowerAsyncModuleInit } from "./async-module-evaluation.js";
import { emitImportMeta } from "./import-meta.js";
import { emitModuleNamespaceObject, type ModuleNamespaceObject } from "./module-namespace-objects.js";
import { switchCompletion } from "../eval/switch-completion.js";
import { isResourceStatement } from "../../shared/var-declaration-lists.js";
import { irDynamic, type IrFuncRef, type IrValueId } from "../nodes.js";
import { IrInvariantError } from "../outcomes.js";
import {
  MODULE_INIT_CHUNK_FUNCTION_PREFIX,
  planModuleInitChunkDispatch,
  planModuleInitChunks,
} from "../../shared/module-init-chunk-plan.js";

/** The resolver's answers the `<module-init>` lowering reads (`IrFromAstResolver` extends it). */
export interface ModuleInitResolver {
  /** Restricted lexical binding that fails GlobalDeclarationInstantiation. */
  restrictedGlobal?(): string | undefined;
  /** (#7106) Reserve one `<module-init>` chunk function's Wasm name in the module's name space. */
  moduleInitChunkName?(preferred: string): string;
  /** (#7354 F1b) The function declarations this init makes as values (`function-declaration-values.ts`). */
  moduleInitFunctionValues?(): readonly FunctionDeclarationValue[];
  /** (#8162) The namespace objects this init makes: those of the modules it answers for that some code reads. */
  moduleInitNamespaceObjects?(): readonly ModuleNamespaceObject[];
  /** (#8894) The namespace home whose TDZ slot tells an `import()` that this module has started, if one runs it. */
  importedNamespace?(): ModuleBindingGlobal | undefined;
  /** (#8990) The home of the module's `import.meta` object, if its code names one. */
  importMetaHome?(): ModuleBindingGlobal | undefined;
  /** (#8990) The homes of the `import.meta` objects this init makes, of the same modules as the namespace objects. */
  moduleInitImportMetas?(): readonly ModuleBindingGlobal[];
  /** (#9209) How the module takes part in a graph where modules await, if its program has one. */
  asyncModuleInit?(): AsyncModuleInit | undefined;
  /** (#7557) The realm may hold built-ins the program calls through values: install the realm's caller. */
  realmBuiltinCaller?(): boolean;
  /** (#9262) This initializer is the first of the program's own: it freezes the built-ins (`CompileOptions`). */
  freezesBuiltIns?(): boolean;
  /** (#8071) The program may enqueue promise jobs, which run when its startup ends. */
  realmJobs?(): boolean;
  /** (#8722) No other initializer runs after this one: the queued jobs run after it (§9.5), not between two modules. */
  endsStartup?(): boolean;
  /** (#8722) An error this initializer throws ends the program: a module's, not that of a text `eval` runs. */
  errorEndsStartup?(): boolean;
  /**
   * The home a read of the binding `statement` initializes reads, if there is one: (#8093) the `*default*` binding of an
   * `export default <expression>`, (#7840) a class declaration's.
   */
  declarationHome?(statement: ts.ExportAssignment | ts.ClassDeclaration): ModuleBindingGlobal | undefined;
  /** Whether the binding of `declaration` is a property of the global object. */
  ownsScriptVarProperty?(declaration: ts.VariableDeclaration | ts.FunctionDeclaration): boolean;
}

/** The slice of the `<module-init>` lowering context this module reads and extends. */
export interface ModuleInitChunkHost extends LiftedFunctionHost, DisposalContext {
  readonly builder: IrFunctionBuilder;
  /** (#7489) With the function values' code strictness (`FunctionValueHost`). */
  readonly resolver?: NonNullable<FunctionValueHost["resolver"]> & ModuleInitResolver & DisposalContext["resolver"];
}

/** What only from-ast can do for the initializer. */
export interface ModuleInitLowering<C> {
  lowerStatement(statement: ts.Statement, cx: C): void;
  /** (#8722) Start what `lowerBody` lowers as a coroutine; its answer is the promise of that. */
  startCoroutine(lowerBody: (cx: C) => void, cx: C): IrValueId;
}

/**
 * Lower the initializer's statements with `lowerStatement`: in place when they
 * fit one chunk, else one derived function per planned chunk plus the dispatch
 * calls. (#7354 F1b) The function declarations read as values are made first.
 * (#9653) The statements from the first one that awaits or declares a resource
 * share one body, at whose end the resources are disposed; (#8722) it is a
 * coroutine's (`startCoroutine`) if one of them awaits. Where no other module awaits, none waits for it, so its promise
 * is asked only for its outcome, after the last job; (#9209) else the graph's
 * evaluation decides when the body runs (`async-module-evaluation.ts`).
 */
export function lowerModuleInitBody<C extends ModuleInitChunkHost>(
  statements: readonly ts.Statement[],
  cx: C,
  { lowerStatement, startCoroutine }: ModuleInitLowering<C>,
  lowerCompletion?: (expression: ts.Expression, cx: C) => IrValueId,
): readonly IrValueId[] {
  // Raise before any Script statement or declaration initializer. Still lower the
  // unreachable body so every planned closure and chunk keeps its physical owner.
  const restricted = cx.resolver?.restrictedGlobal?.();
  if (restricted !== undefined)
    throwRealmError("%SyntaxError%", "Identifier '" + restricted + "' has already been declared", cx.builder);
  const { before, from, awaits } = splitAtScope(statements);
  const lowerFrom = (body: C): void => lowerScope(from, body, lowerStatement);
  const evaluate = (lower: (body: C) => void) => (awaits ? startCoroutine(lower, cx) : void lower(cx));
  const asyncModule = cx.resolver?.asyncModuleInit?.();
  if (asyncModule) {
    lowerAsyncModuleInit(cx.builder, asyncModule, {
      instantiate: () => emitModuleInstantiation(cx),
      runStartup: (startup) => runningJobs(cx, startup),
      body: () =>
        evaluate((body) => {
          lowerChunks(before, body, lowerStatement);
          lowerFrom(body);
        }),
    });
    return [];
  }
  if (!lowerCompletion) {
    runningJobs(cx, () => {
      lowerModuleInitStatements(before, cx, lowerStatement);
      return evaluate(lowerFrom);
    });
    return [];
  }
  const tail = statements.at(-1);
  if (tail && ts.isExpressionStatement(tail)) {
    lowerModuleInitStatements(statements.slice(0, -1), cx, lowerStatement);
    return [lowerCompletion(tail.expression, cx)];
  }
  const values = switchCompletion(statements);
  if (values) {
    const slot = cx.builder.declareSlot("__eval_completion", { kind: "externref" });
    cx.builder.emitSlotWrite(slot, cx.builder.emitDynUndefined());
    lowerModuleInitStatements(statements, { ...cx, evalValues: { slot, values } }, lowerStatement);
    return [cx.builder.emitSlotReadAs(slot, irDynamic())];
  }
  if (!completesWithUndefined(statements))
    throw new IrInvariantError("selection-preparation-mismatch", "build", "eval source lost its final expression");
  lowerModuleInitStatements(statements, cx, lowerStatement);
  return [cx.builder.emitDynUndefined()];
}

/** The statements before the first one that awaits or declares a resource, those from it on, and whether one awaits. */
function splitAtScope(statements: readonly ts.Statement[]) {
  const first = statements.findIndex((statement) => suspendsAtAwait(statement) || isResourceStatement(statement));
  const end = first < 0 ? statements.length : first;
  const from = statements.slice(end);
  return { before: statements.slice(0, end), from, awaits: from.some(suspendsAtAwait) };
}

/** Lower the statements of one body, at whose end the resources they declare are disposed. */
function lowerScope<C extends ModuleInitChunkHost>(
  statements: readonly ts.Statement[],
  cx: C,
  lowerStatement: (statement: ts.Statement, cx: C) => void,
): void {
  const lower = (body: C): void => {
    for (const statement of statements) lowerStatement(statement, body);
  };
  if (opensResources(statements, cx)) disposing(statements, cx, lower);
  else lower(cx);
}

/**
 * Lower the initializer with `evaluate`, which answers the promise of an awaiting one, and run the realm's queued jobs
 * when startup ends: after the last initializer, or after the module that throws, whose error then goes on. The job
 * queue does not depend on how the code that filled it ended (§9.5.5 HostEnqueuePromiseJob). A Script that throws runs
 * none, as in Node, whose process ends there.
 */
function runningJobs({ builder, resolver }: ModuleInitChunkHost, evaluate: () => IrValueId | undefined): void {
  if (resolver?.realmJobs?.() !== true) return void evaluate();
  const run = (): void => {
    const evaluation = evaluate();
    if (resolver.endsStartup?.() === true) builder.emitCall(irRuntimeFuncRef(REALM_DRAIN_JOBS_HELPER), [], null);
    if (evaluation !== undefined) builder.emitCall(irRuntimeFuncRef(IR_DYN_ASYNC_OUTCOME), [evaluation], null);
  };
  if (resolver.errorEndsStartup?.() !== true) return void run();
  const body = builder.collectBodyInstrs(run);
  const payloadSlot = builder.declareSlot("__startup_error", { kind: "externref" });
  const caught = builder.collectBodyInstrs(() => {
    builder.emitCall(irRuntimeFuncRef(REALM_DRAIN_LAST_JOBS_HELPER), [], null);
    builder.emitThrow(builder.emitSlotReadAs(payloadSlot, irDynamic()));
  });
  builder.emitTry({ body, catchClause: { payloadSlot, body: caught } });
}

function lowerModuleInitStatements<C extends ModuleInitChunkHost>(
  statements: readonly ts.Statement[],
  cx: C,
  lowerStatement: (statement: ts.Statement, cx: C) => void,
): void {
  emitModuleInstantiation(cx);
  lowerChunks(statements, cx, lowerStatement);
}

/** What the initializer makes before the source's first statement runs. */
function emitModuleInstantiation(cx: ModuleInitChunkHost): void {
  emitFunctionDeclarationValues(cx, cx.resolver?.moduleInitFunctionValues?.() ?? [], (declaration, object) => {
    // (#8897) The binding of a declaration the global object owns is its property (`script-function-properties.ts`).
    if (cx.resolver?.ownsScriptVarProperty?.(declaration))
      setEvalGlobalVar(cx.builder, functionName(declaration), object);
  });
  for (const namespace of cx.resolver?.moduleInitNamespaceObjects?.() ?? []) emitModuleNamespaceObject(cx, namespace);
  for (const home of cx.resolver?.moduleInitImportMetas?.() ?? []) emitImportMeta(cx.builder, home);
  const imported = cx.resolver?.importedNamespace?.();
  if (imported) endTdz(cx.builder, imported);
  if (cx.resolver?.realmBuiltinCaller?.() === true) emitRealmBuiltinCaller(cx);
  if (cx.resolver?.freezesBuiltIns?.() === true) emitFreezeBuiltIns(cx.builder, false);
}

function lowerChunks<C extends ModuleInitChunkHost>(
  statements: readonly ts.Statement[],
  cx: C,
  lowerStatement: (statement: ts.Statement, cx: C) => void,
): void {
  const chunks = planModuleInitChunks(statements.map((node) => ({ node })));
  if (chunks.length <= 1) {
    for (const statement of statements) lowerStatement(statement, cx);
    return;
  }
  const leaves = chunks.map((chunk, index) =>
    liftChunkFunction(cx, `${MODULE_INIT_CHUNK_FUNCTION_PREFIX}${index}`, (builder) => {
      const chunkCx = { ...cx, builder };
      for (const entry of chunk) lowerStatement(entry.node, chunkCx);
    }),
  );
  const roots = planModuleInitChunkDispatch(leaves, (members, level, ordinal) =>
    liftChunkFunction(cx, `${MODULE_INIT_CHUNK_FUNCTION_PREFIX}dispatch_${level}_${ordinal}`, (builder) =>
      emitDispatch(builder, members),
    ),
  );
  emitDispatch(cx.builder, roots);
}

function emitDispatch(builder: IrFunctionBuilder, callees: readonly IrFuncRef[]): void {
  for (const callee of callees) builder.emitCall(callee, [], null);
}

/** One private `[] -> []` derived function of the initializer. */
function liftChunkFunction(
  cx: ModuleInitChunkHost,
  preferredName: string,
  fill: (builder: IrFunctionBuilder) => void,
): IrFuncRef {
  const name = cx.resolver?.moduleInitChunkName?.(preferredName) ?? preferredName;
  return liftFunction(cx, name, [], [], (builder) => {
    fill(builder);
    return [];
  });
}
