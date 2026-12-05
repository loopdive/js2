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
import { IrInvariantError } from "./outcomes.js";
import type { IrValueId } from "./nodes.js";
import { ts } from "../ts-api.js";
import type { AllocSiteRegistry } from "./alloc-registry.js";
import { IrFunctionBuilder } from "./builder.js";
import { irUnitFuncRef } from "./callable-bindings.js";
import {
  emitFunctionDeclarationValues,
  type FunctionDeclarationValue,
  type FunctionValueHost,
} from "./function-declaration-values.js";
import { emitRealmBuiltinCaller } from "./realm-builtin-caller.js";
import {
  allocateLiftedFunctionArtifact,
  recordLiftedUnitProvenance,
  type IrDerivedUnitProvenance,
  type IrUnitId,
} from "./identity.js";
import type { IrFuncRef, IrFunction } from "./nodes.js";
import {
  MODULE_INIT_CHUNK_FUNCTION_PREFIX,
  planModuleInitChunkDispatch,
  planModuleInitChunks,
} from "../shared/module-init-chunk-plan.js";

/** The resolver's answers the `<module-init>` lowering reads (`IrFromAstResolver` extends it). */
export interface ModuleInitResolver {
  /** (#7106) Reserve one `<module-init>` chunk function's Wasm name in the module's name space. */
  moduleInitChunkName?(preferred: string): string;
  /** (#7354 F1b) The function declarations a script's module-init makes as values (`function-declaration-values.ts`). */
  moduleInitFunctionValues?(): readonly FunctionDeclarationValue[];
  /** (#7557) The realm may hold built-ins the program calls through values: install the realm's caller. */
  realmBuiltinCaller?(): boolean;
}

/** The slice of the `<module-init>` lowering context this module reads and extends. */
export interface ModuleInitChunkHost {
  readonly builder: IrFunctionBuilder;
  readonly ownerUnitId: IrUnitId;
  readonly liftedCounter: { value: number };
  readonly lifted: IrFunction[];
  readonly liftedUnitProvenance: IrDerivedUnitProvenance[];
  readonly allocRegistry?: AllocSiteRegistry;
  /** (#7489) With the function values' code strictness (`FunctionValueHost`). */
  readonly resolver?: NonNullable<FunctionValueHost["resolver"]> & ModuleInitResolver;
}

/**
 * Lower the initializer's statements with `lowerStatement`: in place when they
 * fit one chunk, else one derived function per planned chunk plus the dispatch
 * calls. (#7354 F1b) The function declarations read as values are made first.
 */
export function lowerModuleInitBody<C extends ModuleInitChunkHost>(
  statements: readonly ts.Statement[],
  cx: C,
  lowerStatement: (statement: ts.Statement, cx: C) => void,
  lowerCompletion?: (expression: ts.Expression, cx: C) => IrValueId,
): readonly IrValueId[] {
  if (!lowerCompletion) {
    lowerModuleInitStatements(statements, cx, lowerStatement);
    return [];
  }
  const tail = statements.at(-1);
  if (!tail || !ts.isExpressionStatement(tail))
    throw new IrInvariantError("selection-preparation-mismatch", "build", "eval source lost its final expression");
  lowerModuleInitStatements(statements.slice(0, -1), cx, lowerStatement);
  return [lowerCompletion(tail.expression, cx)];
}

function lowerModuleInitStatements<C extends ModuleInitChunkHost>(
  statements: readonly ts.Statement[],
  cx: C,
  lowerStatement: (statement: ts.Statement, cx: C) => void,
): void {
  emitFunctionDeclarationValues(cx, cx.resolver?.moduleInitFunctionValues?.() ?? []);
  if (cx.resolver?.realmBuiltinCaller?.() === true) emitRealmBuiltinCaller(cx);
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
  const identity = allocateLiftedFunctionArtifact(cx, () => name);
  recordLiftedUnitProvenance(identity, cx);
  const builder = new IrFunctionBuilder(identity, [], false, cx.allocRegistry);
  builder.openBlock();
  fill(builder);
  builder.terminate({ kind: "return", values: [] });
  cx.lifted.push(builder.finish());
  return irUnitFuncRef(identity);
}
