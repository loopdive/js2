// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) The Test262 host's private entry for a new realm, a name no program binds: `$262.createRealm` takes the
 * realm's global object from `__js2wasm_create_realm()` (`scripts/test262-fyi-runtime.js`) where `typeof` says the
 * entry is a function, as `$262.detachArrayBuffer` calls `__js2wasm_detach_array_buffer`. Where the Script calls
 * `$262.createRealm` n times, the entry is one and the module holds n copies of the realm
 * (`backend/wasmgc/program/realm-copies.ts`), the entry's k-th call answering the k-th copy's global object. Where it
 * calls it nowhere, (#9304) the entry's call stops, and the program holds neither a copy nor the stand-in realm that the
 * runtime keeps for a host without the entry.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { emitUnsupportedValue } from "../dynamic/unsupported-value.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import { FUNCTION_REALM_MASK } from "../../shared/contracts/realm-brands.js";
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
 * The realms `file` makes, where it names the entry: each `$262.createRealm(…)` call site as often as the source calls
 * the function it stands in, up to the most realms a function can name. A call past the copies (also in a loop or by a
 * callback) stops, `realm-copies.ts`. None elsewhere.
 */
export function realmCopyCount(file: ts.SourceFile): number {
  let count = counts.get(file);
  if (count === undefined) {
    const sites: ts.Node[] = [];
    const calls = new Map<string, ts.Node[]>();
    let names = false;
    const visit = (node: ts.Node): void => {
      names ||= ts.isIdentifier(node) && node.text === CREATE_REALM_ENTRY;
      if (createsRealm(node)) sites.push(node);
      else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const { text } = node.expression;
        calls.set(text, [...(calls.get(text) ?? []), node]);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    const runs = names ? sites.reduce((sum, site) => sum + timesRun(site, calls, new Set()), 0) : 0;
    count = Math.min(runs, FUNCTION_REALM_MASK);
    counts.set(file, count);
  }
  return count;
}

/** How often `site` runs if each of the `calls`, by callee name, runs once; `within` are the functions being counted. */
function timesRun(site: ts.Node, calls: ReadonlyMap<string, readonly ts.Node[]>, within: ReadonlySet<ts.Node>): number {
  const fn = ts.findAncestor(site, ts.isFunctionLike);
  if (!fn || within.has(fn)) return 1;
  const name = fn.name ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : undefined);
  const callers = (name && ts.isIdentifier(name) && calls.get(name.text)) || [];
  const inside = new Set([...within, fn]);
  return Math.max(
    1,
    callers.reduce((sum, call) => sum + timesRun(call, calls, inside), 0),
  );
}

/**
 * Whether the program makes realms. Its built-ins are then reached through a copy's global object by name: its realm
 * stores those it reads as members of another object (`globalNamesByKey`'s `otherRealm`), and holds the constructors
 * and methods it calls or constructs as values (`methodValueSurvey`, `source-plain-objects.ts`), whose
 * `ProgramObjects.makesRealms` tells the legalization (`crossesRealms`) that a value may be another realm's.
 */
export const makesRealms = (sourceFiles: readonly ts.SourceFile[]): boolean =>
  sourceFiles.some((file) => realmCopyCount(file) > 0);

/** The `typeof` of an unbound `id` that names the entry. */
export const createRealmEntryTypeof = (id: ts.Identifier): "function" | undefined =>
  id.text === CREATE_REALM_ENTRY ? "function" : undefined;

/**
 * The entry's call, without arguments: in a Script that makes realms one helper call of the copy count, which the
 * legalization writes as the realm's entry; elsewhere a stop.
 */
export function lowerCreateRealmCall(expr: ts.CallExpression, builder: IrFunctionBuilder): IrValueId {
  const count = realmCopyCount(expr.getSourceFile());
  if (expr.arguments.length > 0) demoteToLegacy("call-resolution-unsupported", `${CREATE_REALM_ENTRY} with arguments`);
  if (count === 0) return emitUnsupportedValue(builder);
  const copies = builder.emitConst({ kind: "i32", value: count }, irVal({ kind: "i32" }));
  return builder.emitCall(irRuntimeFuncRef(CREATE_REALM_ENTRY), [copies], irDynamic(JS_TAG_IDS.Object))!;
}
