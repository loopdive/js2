// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) The Test262 host's private entry for a new realm, a name no program binds: `$262.createRealm` takes the
 * realm's global object from `__js2wasm_create_realm()` (`scripts/test262-fyi-runtime.js`) where `typeof` says the
 * entry is a function, as `$262.detachArrayBuffer` calls `__js2wasm_detach_array_buffer`. Where the Script calls
 * `$262.createRealm` n times, the entry is one and the module holds n copies of the realm
 * (`backend/wasmgc/program/realm-copies.ts`), the entry's k-th call answering the k-th copy's global object. Where it
 * calls it nowhere, `typeof` folds to "undefined": the stand-in is the program's, and the entry's call is not.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

const counts = new WeakMap<ts.SourceFile, number>();

/** A call `$262.createRealm(…)`. */
const createsRealm = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "createRealm" &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "$262";

/**
 * The realms `file` makes, where it names the entry: its `$262.createRealm(…)` call sites, a bound, since a site runs
 * once per copy at most (a call past the copies stops, `realm-copies.ts`); none elsewhere.
 */
export function realmCopyCount(file: ts.SourceFile): number {
  let count = counts.get(file);
  if (count === undefined) {
    let calls = 0;
    let names = false;
    const visit = (node: ts.Node): void => {
      names ||= ts.isIdentifier(node) && node.text === CREATE_REALM_ENTRY;
      if (createsRealm(node)) calls++;
      ts.forEachChild(node, visit);
    };
    visit(file);
    count = names ? calls : 0;
    counts.set(file, count);
  }
  return count;
}

/**
 * Whether the program makes realms. Its built-ins are then reached through a copy's global object by name: its realm
 * stores those it reads as members of another object (`globalNamesByKey`'s `otherRealm`), and holds the constructors
 * and methods it calls or constructs as values (`methodValueSurvey`, `source-plain-objects.ts`), whose
 * `ProgramObjects.makesRealms` tells the legalization (`crossesRealms`) that a value may be another realm's.
 */
export const makesRealms = (sourceFiles: readonly ts.SourceFile[]): boolean =>
  sourceFiles.some((file) => realmCopyCount(file) > 0);

/** The `typeof` of an unbound `id` that names the entry: a function in a Script that makes realms. */
export const createRealmEntryTypeof = (id: ts.Identifier): "function" | "undefined" | undefined =>
  id.text !== CREATE_REALM_ENTRY ? undefined : realmCopyCount(id.getSourceFile()) > 0 ? "function" : "undefined";

/**
 * The entry's call, in a Script that makes realms and without arguments: one helper call of the copy count, which the
 * legalization writes as the realm's entry.
 */
export function lowerCreateRealmCall(expr: ts.CallExpression, builder: IrFunctionBuilder): IrValueId {
  const count = realmCopyCount(expr.getSourceFile());
  if (count === 0 || expr.arguments.length > 0)
    demoteToLegacy("call-resolution-unsupported", `${CREATE_REALM_ENTRY} outside a $262.createRealm of its Script`);
  const copies = builder.emitConst({ kind: "i32", value: count }, irVal({ kind: "i32" }));
  return builder.emitCall(irRuntimeFuncRef(CREATE_REALM_ENTRY), [copies], irDynamic(JS_TAG_IDS.Object))!;
}
