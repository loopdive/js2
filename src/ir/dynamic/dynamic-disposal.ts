// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8591) The scope of `using` declarations on the Prepared path: a statement list (a block's, a function body's) or a
// loop with a `using` head. What is lowered in the scope runs in a `try` whose catch disposes the scope's resources
// with the throw completion and throws the error that remains, and whose finally disposes them with a normal one
// (`return`, `break`, `continue`, the end of the list). A disposal takes the resources out of the scope first, so the
// finally after the catch, or a catch after the finally, finds none.
//
// (#8973) The frame of a scope with an `await using` disposes them itself (`async/async-disposal.ts`), so only a
// coroutine's scope can hold one.
import { ts } from "../../ts-api.js";
import {
  IR_DYN_ASYNC_RESOURCE_ADD,
  IR_DYN_RESOURCES_DISPOSE,
  IR_DYN_RESOURCES_DISPOSE_THROW,
  IR_DYN_RESOURCE_ADD,
} from "../../shared/contracts/dynamic-disposal-helper.js";
import { isAwaitUsingDeclarationList, isResourceDeclarationList } from "../../shared/var-declaration-lists.js";
import { disposingAsync } from "../async/async-disposal.js";
import { awaitIn } from "../async/frame-steps.js";
import { isSyncGeneratorFunction } from "../async/generator-selection.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { onPreparedDynamicLane } from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { IrUnsupportedError } from "../outcomes.js";

const EXTERNREF = irVal({ kind: "externref" });

/** The node whose end disposes the resources, and AddDisposableResource of a value a declaration of `list` binds. */
export interface ResourceScope {
  readonly owner: ts.Node;
  readonly add: (list: ts.VariableDeclarationList, value: IrValueId) => void;
}

interface DisposalContext {
  readonly builder: IrFunctionBuilder;
  readonly funcName: string;
  readonly funcKind: string;
  readonly asyncGenerator?: boolean;
  readonly resolver?: Parameters<typeof onPreparedDynamicLane>[0];
  readonly resources?: ResourceScope;
}

/** The scope a declaration list's bindings end with. */
const scopeOf = (list: ts.VariableDeclarationList): ts.Node =>
  ts.isVariableStatement(list.parent) ? list.parent.parent : list.parent;

type DisposingScope = ts.ForStatement | ts.ForOfStatement | readonly ts.Statement[];

const isStatementList = (scope: DisposingScope): scope is readonly ts.Statement[] => Array.isArray(scope);

/** The resources `scope` itself declares, in a loop's head or among its statements: where they end, and how. */
function resourcesOf(scope: DisposingScope): { readonly owner: ts.Node; readonly awaits: boolean } | undefined {
  const lists = (
    isStatementList(scope)
      ? scope.map((statement) => (ts.isVariableStatement(statement) ? statement.declarationList : undefined))
      : [scope.initializer]
  ).filter(
    (list): list is ts.VariableDeclarationList =>
      list !== undefined && ts.isVariableDeclarationList(list) && isResourceDeclarationList(list),
  );
  return lists[0] && { owner: scopeOf(lists[0]), awaits: lists.some(isAwaitUsingDeclarationList) };
}

/** Whether the frame `cx` lowers awaits at `node`: a coroutine's does, a sync generator's only yields. */
const frameAwaits = (node: ts.Node, cx: DisposalContext): boolean => {
  const fn = ts.findAncestor(node, ts.isFunctionLike);
  return cx.funcKind === "generator" && (fn === undefined || !isSyncGeneratorFunction(fn));
};

/** Whether `list` declares resources the Prepared lane disposes or refuses (`resourceScopeOf`). */
export const declaresResources = (list: ts.VariableDeclarationList, cx: DisposalContext): boolean =>
  isResourceDeclarationList(list) && onPreparedDynamicLane(cx.resolver);

/** Whether `scope`, a loop or a statement list, declares resources that no scope around `cx` holds yet. */
export function opensResources(scope: DisposingScope, cx: DisposalContext): boolean {
  if (!onPreparedDynamicLane(cx.resolver)) return false;
  const resources = resourcesOf(scope);
  return (
    resources !== undefined &&
    resources.owner !== cx.resources?.owner &&
    (!resources.awaits || frameAwaits(resources.owner, cx))
  );
}

/** Lower a scope that opens resources (`opensResources`) in `cx` with them. */
export function disposing<C extends DisposalContext>(scope: DisposingScope, cx: C, lower: (cx: C) => void): void {
  const { builder } = cx;
  const slot = builder.declareSlot("__resources", { kind: "externref" });
  const read = (): IrValueId => builder.emitSlotReadAs(slot, irDynamic());
  const clear = (): void => builder.emitSlotWrite(slot, builder.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF));
  const take = (): IrValueId => {
    const resources = read();
    clear();
    return resources;
  };
  const add: ResourceScope["add"] = (list, value) => {
    const helper = irRuntimeFuncRef(
      isAwaitUsingDeclarationList(list) ? IR_DYN_ASYNC_RESOURCE_ADD : IR_DYN_RESOURCE_ADD,
    );
    builder.emitSlotWrite(slot, builder.emitCall(helper, [read(), value], irDynamic()));
  };
  const { owner, awaits } = resourcesOf(scope)!;
  const lowerBody = (): void => lower({ ...cx, resources: { owner, add } });
  clear();
  if (awaits) {
    disposingAsync(builder, awaitIn(cx), slot, lowerBody);
    return;
  }
  const body = builder.collectBodyInstrs(lowerBody);
  const payloadSlot = builder.declareSlot("__disposal_error", { kind: "externref" });
  const caught = builder.collectBodyInstrs(() => {
    const args = [take(), builder.emitSlotReadAs(payloadSlot, irDynamic())];
    builder.emitThrow(builder.emitCall(irRuntimeFuncRef(IR_DYN_RESOURCES_DISPOSE_THROW), args, irDynamic()));
  });
  const finallyBody = builder.collectBodyInstrs(() => {
    builder.emitCall(irRuntimeFuncRef(IR_DYN_RESOURCES_DISPOSE), [take()], null);
  });
  builder.emitTry({ body, catchClause: { payloadSlot, body: caught }, finallyBody });
}

/**
 * The scope that holds the resources of `list`. A module's top-level resource has none (its statements are lowered in
 * separate functions), nor has an `await using` outside a coroutine.
 */
export function resourceScopeOf(list: ts.VariableDeclarationList, cx: DisposalContext): ResourceScope {
  if (cx.resources?.owner === scopeOf(list)) return cx.resources;
  const kind = isAwaitUsingDeclarationList(list) ? "await using" : "using";
  throw new IrUnsupportedError(
    "body-shape-rejected",
    "build",
    `ir/from-ast: '${kind}' declaration without a scope that disposes it in ${cx.funcName}`,
  );
}
