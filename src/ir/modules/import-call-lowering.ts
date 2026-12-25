// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) `import(specifier, options)` (§13.3.10) on the Prepared path. A program shares one function per source that
 * holds such a call, since a specifier is relative to it, and one per deferred module, which runs its initializer once.
 *
 * EvaluateImportCall runs up to the host's load before the call returns, and every throw of it rejects the promise, so
 * its body is a coroutine as an async function's is. Its one `await` puts the evaluation of the module into a job.
 */
import type { ts } from "../../ts-api.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import {
  dynamicImportHelper,
  evaluateModuleHelper,
  type ImportPhase,
} from "../../shared/contracts/dynamic-import-helper.js";
import { type ImportCall, importPhase } from "../../shared/import-calls.js";
import type { ModuleType } from "../../shared/contracts/typed-module.js";
import { IR_DYN_ASYNC_START } from "../../shared/contracts/async-function-helper.js";
import { emitCoroutineStart } from "../async/generator-closures.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { throwRealmError } from "../functions/function-object-lowering.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, irVal, type IrFuncRef, type IrType, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorAlways } from "../realm/throw-type-error.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { emitRequestedModuleType, isText } from "./import-attributes.js";

/** The property of a failed module's state that holds its error. */
const ERROR = "error";
const DYNAMIC = irDynamic();
const STRING: IrType = { kind: "string" };
const EXTERNAL = irVal({ kind: "externref" });
const I32 = irVal({ kind: "i32" });

/** `importModule(specifier, options)` for `call`, an `import()` whose operands `lower` evaluates. */
export function lowerImportCall<C extends { readonly builder: IrFunctionBuilder }>(
  call: ts.CallExpression,
  importModule: IrFuncRef,
  cx: C,
  lower: (operand: ts.Expression, cx: C) => IrValueId,
): IrValueId {
  if (importPhase(call as ImportCall) === "evaluate") return cx.builder.emitCall(importModule, [], DYNAMIC);
  const [specifier, options] = call.arguments;
  const operands = [lower(specifier!, cx), options ? lower(options, cx) : cx.builder.emitDynUndefined()];
  return cx.builder.emitCall(importModule, operands, DYNAMIC);
}

/** How an `import()` names a module of the program. */
export interface ModuleNames {
  readonly specifiers: readonly string[];
  /** Undefined: JavaScript. */
  readonly type: ModuleType | undefined;
}

/** A module an `import()` may load, as its function reads it. */
export interface ImportedModule extends ModuleNames {
  /** The deferred modules its evaluation runs, by their place in the inventory. */
  readonly evaluates: readonly number[];
  readonly namespace: ModuleBindingGlobal;
}

/** A module that runs on its first import. */
export interface DeferredModule {
  readonly initializer: IrFuncRef;
  /**
   * The state of its evaluation: null before; then the namespace object, which the initializer stores first; after a
   * throw an object that holds the [[EvaluationError]] (§16.2.1.6), and the binding is uninitialized again.
   */
  readonly namespace: ModuleBindingGlobal;
}

/** The `import()` calls of one source in one phase. */
export interface SourceImports {
  readonly modules: readonly ImportedModule[];
  /** (#9089) The modules the program holds and does not prepare for these calls (`answerUnloadable`). */
  readonly unloadable: readonly ModuleNames[];
  readonly takeOptions: boolean;
}

export interface ImportCallPlan {
  importsOf(source: number, phase: ImportPhase): SourceImports;
  deferredModule(source: number): DeferredModule;
  /** The namespace object of a module, and whether the first question for it evaluates the module: not startup's. */
  evaluatedModule(source: number): { readonly evaluates: boolean; readonly namespace: ModuleBindingGlobal };
}

/** Lift the function a helper symbol of `dynamic-import-helper.ts` names into `host`. */
export function liftDynamicImport(
  host: LiftedFunctionHost,
  symbol: string,
  plan: ImportCallPlan,
): IrFuncRef | undefined {
  const helper = dynamicImportHelper(symbol);
  if (helper === undefined) return undefined;
  if (helper.kind === "import") return liftImportCall(host, plan.importsOf(helper.source, helper.phase), helper.phase);
  return helper.kind === "namespace"
    ? liftEvaluatedNamespace(host, helper.source, plan)
    : liftModuleEvaluation(host, plan.deferredModule(helper.source));
}

const PARAMETERS = [
  ["specifier", DYNAMIC],
  ["options", DYNAMIC],
] as const;

/** The type is the empty string for JavaScript. */
const REQUEST = [
  ["specifier", STRING],
  ["type", STRING],
] as const;

function liftImportCall(host: LiftedFunctionHost, imports: SourceImports, phase: ImportPhase): IrFuncRef {
  const load = liftFunction(host, "__load_module", REQUEST, [DYNAMIC], (builder, [specifier, type]) => [
    loadModule(builder, specifier!, type!, imports, phase),
  ]);
  const steps = liftFunction(host, "__import_module", PARAMETERS, [DYNAMIC], (builder, [specifier, options]) => {
    builder.setFuncKind("generator");
    emitCoroutineStart(builder);
    const name = builder.emitDynToString(specifier!);
    const type = imports.takeOptions ? emitRequestedModuleType(builder, options!) : builder.emitStringConst("");
    builder.emitGenYield(builder.emitDynUndefined());
    return [builder.emitCall(load, [name, type], DYNAMIC)!];
  });
  return liftFunction(host, "__import", PARAMETERS, [DYNAMIC], (builder, args) => [
    builder.emitCall(irRuntimeFuncRef(IR_DYN_ASYNC_START), [builder.emitCall(steps, args, DYNAMIC)!], DYNAMIC)!,
  ]);
}

/**
 * The answer for a module the program holds and does not prepare. (#9323) A JavaScript module has no source object
 * (GetModuleSource of a Source Text Module Record), which is a SyntaxError. A deferred namespace is not implemented.
 */
function answerUnloadable(builder: IrFunctionBuilder, phase: ImportPhase): void {
  if (phase === "source") throwRealmError("%SyntaxError%", "Module has no source representation", builder);
  else builder.emitIntrinsic("js.value.unsupported", []);
}

/** Evaluate the module a request names and answer its namespace object; a TypeError where the program holds none. */
function loadModule(
  builder: IrFunctionBuilder,
  specifier: IrValueId,
  requestedType: IrValueId,
  { modules, unloadable }: SourceImports,
  phase: ImportPhase,
): IrValueId {
  const where = ({ specifiers, type }: ModuleNames, answer: () => void): void => {
    for (const text of specifiers) {
      const cond = builder.emitBinary(
        "i32.and",
        isText(builder, specifier, text),
        isText(builder, requestedType, type ?? ""),
        irBool(),
      );
      builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(answer), else: [] });
    }
  };
  for (const module of modules)
    where(module, () => {
      for (const evaluated of module.evaluates)
        builder.emitCall(irRuntimeFuncRef(evaluateModuleHelper(evaluated)), [], null);
      builder.emitEarlyReturn(builder.emitGlobalGet(module.namespace.globalRef, module.namespace.type));
    });
  for (const module of unloadable) where(module, () => answerUnloadable(builder, phase));
  emitThrowTypeErrorAlways(builder, "Cannot find module", REALM_TYPE_ERROR);
  return builder.emitDynUndefined();
}

/** (#9336) `import.evaluate()`: run the body of a module once, if startup does not, and answer its namespace object. */
function liftEvaluatedNamespace(host: LiftedFunctionHost, source: number, plan: ImportCallPlan): IrFuncRef {
  const { evaluates, namespace } = plan.evaluatedModule(source);
  return liftFunction(host, "__evaluated_namespace", [], [DYNAMIC], (builder) => {
    if (evaluates) builder.emitCall(irRuntimeFuncRef(evaluateModuleHelper(source)), [], null);
    return [builder.emitGlobalGet(namespace.globalRef, namespace.type)];
  });
}

/** §16.2.1.6.1.3 Evaluate of one module without its requests: at most once, and an earlier error is thrown again. */
function liftModuleEvaluation(host: LiftedFunctionHost, { initializer, namespace }: DeferredModule): IrFuncRef {
  return liftFunction(host, "__evaluate_module", [], [], (builder) => {
    const state = (): IrValueId => builder.emitGlobalGet(namespace.globalRef, namespace.type);
    const run = builder.collectBodyInstrs(() => {
      const payloadSlot = builder.declareSlot("__evaluation_error", { kind: "externref" });
      const body = builder.collectBodyInstrs(() => builder.emitCall(initializer, [], null));
      const caught = builder.collectBodyInstrs(() => {
        const failed = builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], EXTERNAL);
        const error = builder.emitCoerceToExternref(builder.emitSlotReadAs(payloadSlot, DYNAMIC));
        const key = builder.emitCoerceToExternref(builder.emitStringConst(ERROR));
        emitDefineDataProperty(builder, failed, key, error, FULL_DATA_DESCRIPTOR);
        builder.emitGlobalSet(namespace.globalRef, builder.emitBox(failed, DYNAMIC));
        builder.emitGlobalSet(namespace.tdzGlobalRef!, builder.emitConst({ kind: "i32", value: 0 }, I32));
        builder.emitThrow(builder.emitSlotReadAs(payloadSlot, DYNAMIC));
      });
      builder.emitTry({ body, catchClause: { payloadSlot, body: caught } });
    });
    const failed = builder.collectBodyInstrs(() => {
      const rethrow = builder.collectBodyInstrs(() => {
        const key = builder.emitBox(builder.emitStringConst(ERROR), irDynamic(JS_TAG_IDS.String));
        builder.emitThrow(builder.emitDynMemberGet(state(), key));
      });
      builder.emitIfStmt({ cond: builder.emitTagTest(state(), JS_TAG_IDS.Null), then: run, else: rethrow });
    });
    const evaluated = builder.emitGlobalGet(namespace.tdzGlobalRef!, I32);
    builder.emitIfStmt({ cond: evaluated, then: [], else: failed });
    return [];
  });
}
