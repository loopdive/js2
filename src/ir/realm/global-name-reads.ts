// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8688) The built-ins a program names on the global object (`this.decodeURI`, `g["Array"]`), which its realm then
 * stores there. A constructor or namespace counts only where a member read spells it: the prototype analysis
 * (`intrinsic-prototype-writes.ts`) takes that spelling for a read of the constructor, but no string argument
 * (`f(this, "Array")`), whose read aborts. A function global has no prototype to patch, so a string counts too.
 */
import { ts } from "../../ts-api.js";
import { isNonReferenceName, occurrenceIsWriteTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { GLOBAL_FUNCTION_NAMES, GLOBAL_NAME_IDS, GLOBAL_ROW_KEYS } from "../program/builtin-prototype-keys.js";
import { globalObjectEscapesAt, mayBeGlobalFunctionThis } from "./global-object-escape.js";
import { uncalledMemberCode } from "./uncalled-member-functions.js";

export interface GlobalNameReads {
  /** The names whose built-in the global object stores because the source reads it there. */
  readonly namedGlobals: readonly string[];
  /** The stored built-ins the source also reads bare: such a read does not ask the global object. */
  readonly bareGlobals: readonly string[];
}

/**
 * The global object's names `sources` read, but those `replaced` by a declaration and those a bare assignment stores.
 * Where the object escapes, a member read of the name on any object counts. A read in code no call reaches by name counts
 * only as a bare one: the test262 host object names 24 built-ins in its `createRealm`.
 */
export function globalNameReads(
  sources: readonly ts.SourceFile[],
  isGlobalObject: (node: ts.Expression) => boolean,
  isPristineGlobal: (identifier: ts.Identifier) => boolean,
  replaced: readonly string[],
): GlobalNameReads {
  const direct = new Set<string>();
  const anywhere = new Set<string>();
  const bare = new Set<string>();
  const unkept = new Set(replaced);
  const uncalled = uncalledMemberCode(sources);
  let reached = false;
  let escapes = false;
  const reachesGlobal = (node: ts.Node): node is ts.Expression =>
    (ts.isExpression(node) && isGlobalObject(node)) || mayBeGlobalFunctionThis(node);
  const visit = (node: ts.Node): void => {
    if (reachesGlobal(node)) {
      reached = true;
      escapes ||= globalObjectEscapesAt(node, isPristineGlobal);
    }
    if (ts.isIdentifier(node) && GLOBAL_NAME_IDS.has(node.text) && !isNonReferenceName(node))
      (occurrenceIsWriteTarget(node) ? unkept : bare).add(node.text);
    if (ts.isStringLiteralLike(node) && GLOBAL_FUNCTION_NAMES.has(node.text) && !uncalled(node)) direct.add(node.text);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = literalFieldName(node);
      if (name !== undefined && GLOBAL_NAME_IDS.has(name) && !occurrenceIsWriteTarget(node) && !uncalled(node))
        (reachesGlobal(skipOuterExpressions(node.expression)) ? direct : anywhere).add(name);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  const named = [...(reached ? direct : []), ...(escapes ? anywhere : [])];
  const namedGlobals = [...new Set(named)].filter((name) => !unkept.has(name)).sort();
  const stored = new Set([...namedGlobals, ...GLOBAL_ROW_KEYS]);
  // A written name still counts: the write may be one of a local of that name.
  const bareGlobals = [...bare].filter((name) => stored.has(name) && !replaced.includes(name)).sort();
  return { namedGlobals, bareGlobals };
}
