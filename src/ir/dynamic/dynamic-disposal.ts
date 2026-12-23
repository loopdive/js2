// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8591) The scope of `using` declarations on the Prepared path: a statement list (a block's, a function body's) or a
// loop with a `using` head. What is lowered in the scope runs in a `try` whose catch disposes the scope's resources
// with the throw completion and throws the error that remains, and whose finally disposes them with a normal one
// (`return`, `break`, `continue`, the end of the list). A disposal takes the resources out of the scope first, so the
// finally after the catch, or a catch after the finally, finds none.
import { ts } from "../../ts-api.js";
import {
  IR_DYN_RESOURCES_DISPOSE,
  IR_DYN_RESOURCES_DISPOSE_THROW,
  IR_DYN_RESOURCE_ADD,
} from "../../shared/contracts/dynamic-disposal-helper.js";
import { isResourceDeclarationList, isUsingDeclarationList } from "../../shared/var-declaration-lists.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { onPreparedDynamicLane } from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { IrUnsupportedError } from "../outcomes.js";

const EXTERNREF = irVal({ kind: "externref" });

/** The node whose end disposes the resources, and AddDisposableResource of a dynamic value to them. */
export interface ResourceScope {
  readonly owner: ts.Node;
  readonly add: (value: IrValueId) => void;
}

interface DisposalContext {
  readonly builder: IrFunctionBuilder;
  readonly funcName: string;
  readonly resolver?: Parameters<typeof onPreparedDynamicLane>[0];
  readonly resources?: ResourceScope;
}

/** The scope a declaration list's bindings end with. */
const scopeOf = (list: ts.VariableDeclarationList): ts.Node =>
  ts.isVariableStatement(list.parent) ? list.parent.parent : list.parent;

const isUsingHead = (loop: ts.ForStatement | ts.ForOfStatement): boolean =>
  loop.initializer !== undefined &&
  ts.isVariableDeclarationList(loop.initializer) &&
  isUsingDeclarationList(loop.initializer);

/** Whether `list` declares resources the Prepared lane disposes or refuses (`resourceScopeOf`). */
export const declaresResources = (list: ts.VariableDeclarationList, cx: DisposalContext): boolean =>
  isResourceDeclarationList(list) && onPreparedDynamicLane(cx.resolver);

/** Whether `scope`, a loop or a statement list, declares resources that no scope around `cx` holds yet. */
export function opensResources(
  scope: ts.ForStatement | ts.ForOfStatement | readonly ts.Statement[],
  cx: DisposalContext,
): boolean {
  if (!onPreparedDynamicLane(cx.resolver)) return false;
  if (!isStatementList(scope)) return isUsingHead(scope) && cx.resources?.owner !== scope;
  const using = scope.find((s) => ts.isVariableStatement(s) && isUsingDeclarationList(s.declarationList));
  return using !== undefined && cx.resources?.owner !== using.parent;
}

const isStatementList = (scope: ts.Node | readonly ts.Statement[]): scope is readonly ts.Statement[] =>
  Array.isArray(scope);

/** Lower a scope that opens resources (`opensResources`) in `cx` with them. */
export function disposing<C extends DisposalContext>(
  scope: ts.ForStatement | ts.ForOfStatement | readonly ts.Statement[],
  cx: C,
  lower: (cx: C) => void,
): void {
  const { builder } = cx;
  const slot = builder.declareSlot("__resources", { kind: "externref" });
  const read = (): IrValueId => builder.emitSlotReadAs(slot, irDynamic());
  const clear = (): void => builder.emitSlotWrite(slot, builder.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF));
  const take = (): IrValueId => {
    const resources = read();
    clear();
    return resources;
  };
  const add = (value: IrValueId): void =>
    builder.emitSlotWrite(slot, builder.emitCall(irRuntimeFuncRef(IR_DYN_RESOURCE_ADD), [read(), value], irDynamic()));
  const owner = isStatementList(scope) ? scope[0]!.parent : scope;
  clear();
  const body = builder.collectBodyInstrs(() => lower({ ...cx, resources: { owner, add } }));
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
 * The scope that holds the resources of `list`. A module's top-level `using` has none (its statements are lowered in
 * separate functions), nor has an `await using`, whose disposal awaits.
 */
export function resourceScopeOf(list: ts.VariableDeclarationList, cx: DisposalContext): ResourceScope {
  if (isUsingDeclarationList(list) && cx.resources?.owner === scopeOf(list)) return cx.resources;
  const kind = isUsingDeclarationList(list) ? "using" : "await using";
  throw new IrUnsupportedError(
    "body-shape-rejected",
    "build",
    `ir/from-ast: '${kind}' declaration without a scope that disposes it in ${cx.funcName}`,
  );
}
