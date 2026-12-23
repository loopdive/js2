// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) The Test262 host's private entry for a new realm, a name no program binds: `$262.createRealm` takes the
 * realm's global object from `__js2wasm_create_realm()` (`scripts/test262-fyi-runtime.js`), as `$262.detachArrayBuffer`
 * calls `__js2wasm_detach_array_buffer`. Where the Script calls `createRealm` n times, the module holds n copies of
 * the realm (`backend/wasmgc/program/realm-copies.ts`) and the entry's k-th call answers the k-th copy's global object.
 * Where it calls it nowhere, the entry is an unbound name like any other, and the program's bytes are those of a
 * compiler without this entry.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrFunction } from "../core/nodes.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { isSharedConstruct } from "../program/dynamic-construct.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import { REALM_BUILTIN_CALLER } from "./realm-builtin-caller.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

const counts = new WeakMap<ts.SourceFile, number>();

/**
 * The realms `file` makes, where it names the entry: its `….createRealm(…)` call sites, a bound, since a site runs once
 * per copy at most (a site that runs again stops, `realm-copies.ts`); none elsewhere.
 */
export function realmCopyCount(file: ts.SourceFile): number {
  let count = counts.get(file);
  if (count === undefined) {
    let calls = 0;
    let names = false;
    const visit = (node: ts.Node): void => {
      names ||= ts.isIdentifier(node) && node.text === CREATE_REALM_ENTRY;
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "createRealm"
      )
        calls++;
      ts.forEachChild(node, visit);
    };
    visit(file);
    count = names ? calls : 0;
    counts.set(file, count);
  }
  return count;
}

/** Whether `expr` calls the entry: without arguments, in a Script that makes realms. */
export const callsCreateRealmEntry = (expr: ts.CallExpression): boolean =>
  expr.arguments.length === 0 && realmCopyCount(expr.getSourceFile()) > 0;

/** The entry's call: one helper call of the copy count, which the legalization writes as the realm's entry. */
export function lowerCreateRealmCall(expr: ts.CallExpression, { builder }: { builder: IrFunctionBuilder }): IrValueId {
  const count = builder.emitConst({ kind: "i32", value: realmCopyCount(expr.getSourceFile()) }, irVal({ kind: "i32" }));
  return builder.emitCall(irRuntimeFuncRef(CREATE_REALM_ENTRY), [count], irDynamic(JS_TAG_IDS.Object))!;
}

/**
 * The parameter of `fn` in whose built-in's realm a realm copy runs it, if it is one that does: the realm's built-in
 * caller and the shared construct functions, which call or construct their parameter `callee`.
 */
export const routedCallee = (fn: IrFunction): number | undefined =>
  fn.name === REALM_BUILTIN_CALLER || isSharedConstruct(fn.name)
    ? fn.params.findIndex(({ name }) => name === "callee")
    : undefined;
