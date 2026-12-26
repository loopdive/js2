// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The names a text for another realm refers to, and what each may mean in the function at the end of the Script
 * that holds the text's code (`realm-code-text.ts`).
 */
import { isDeleteOperand, isNonReferenceName, isStoreTarget } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import { REALM_CODE, REALM_CODE_PARAMETERS } from "../program/dynamic-realm-code.js";
import { ts } from "../../ts-api.js";

/** The references of `file` to no binding below its top level. */
export function freeNames(file: ts.SourceFile): readonly ts.Identifier[] {
  const names: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isNonReferenceName(node) && !resolvesBelowScript(node)) names.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** The names a name of the function's own code may mean: the Script's, the function's and the built-ins' it stores to. */
export interface ScriptNames {
  readonly has: (name: string) => boolean;
  /** The Script's `let`, `const` and classes. */
  readonly lexical: ReadonlySet<string>;
  /** The members it stores in a prototype. */
  readonly inherited: ReadonlySet<string>;
  /** The members it stores, deletes or defines in any object. */
  readonly stored: ReadonlySet<string>;
  /** Those among them that it deletes. */
  readonly deleted: ReadonlySet<string>;
}

export function namesAtItsEnd(script: ts.SourceFile): ScriptNames {
  const { names, exact } = scriptGlobalDeclarations(script);
  const lexical = new Set(scriptGlobalLexicalNames(script).map(({ text }) => text));
  const { stored, inherited, deleted } = storedMembers(script);
  // The compiler takes a built-in's plain name for the realm's own value, which `other.Map = f` replaces.
  const replaced = [...stored].filter(realmOwnsGlobal);
  const all = new Set([...names, ...lexical, ...replaced, REALM_CODE, "arguments", ...REALM_CODE_PARAMETERS]);
  return { has: (name) => !exact || all.has(name), lexical, inherited, stored, deleted };
}

/** The literal member names that `script` writes, deletes or defines on any object, and those on a `prototype`. */
function storedMembers(script: ts.SourceFile) {
  const [stored, inherited, deleted] = [new Set<string>(), new Set<string>(), new Set<string>()];
  const note = (object: ts.Expression, name: string | undefined): void => {
    if (name === undefined) return;
    stored.add(name);
    if (isMember(object) && literalFieldName(object) === "prototype") inherited.add(name);
  };
  const visit = (node: ts.Node): void => {
    if (isMember(node) && (isStoreTarget(node) || isDeleteOperand(node))) note(node.expression, literalFieldName(node));
    if (isMember(node) && isDeleteOperand(node)) deleted.add(literalFieldName(node) ?? "");
    // `Object.defineProperty(object, "name", …)` and its like in `Reflect`.
    if (ts.isCallExpression(node)) {
      const [object, key] = node.arguments;
      if (object && key && ts.isStringLiteralLike(key)) note(object, key.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(script);
  return { stored, inherited, deleted };
}

const isMember = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
