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
  /** Those but the stored members, which code that runs before the Script does not meet. */
  readonly binds: (name: string) => boolean;
  /** The Script's `let`, `const` and classes. */
  readonly lexical: ReadonlySet<string>;
  /** The members it stores in a prototype. */
  readonly inherited: ReadonlySet<string>;
  /** Whether it may store, delete or define the member in some object. */
  readonly mayStore: (name: string) => boolean;
  readonly mayDelete: (name: string) => boolean;
}

export function namesAtItsEnd(script: ts.SourceFile): ScriptNames {
  const { names, exact } = scriptGlobalDeclarations(script);
  const lexical = new Set(scriptGlobalLexicalNames(script).map(({ text }) => text));
  const { stored, ...members } = storedMembers(script);
  // The compiler takes a built-in's plain name for the realm's own value, which `other.Map = f` replaces.
  const isReplaced = (name: string): boolean => stored.has(name) && realmOwnsGlobal(name);
  const bound = new Set([...names, ...lexical, REALM_CODE, "arguments", ...REALM_CODE_PARAMETERS]);
  const binds = (name: string): boolean => !exact || bound.has(name);
  return { has: (name) => binds(name) || isReplaced(name), binds, lexical, ...members };
}

/** The functions that store members by the names of another object, by the key they are given, and that delete one. */
const COPIES_MEMBERS: ReadonlySet<string> = new Set(["assign", "defineProperties"]);
const STORES_MEMBER: ReadonlySet<string> = new Set(["defineProperty", "set", "__defineGetter__", "__defineSetter__"]);
const DELETES_MEMBER = "deleteProperty";

/**
 * The literal member names that `script` writes, deletes or defines on any object, and those on a `prototype`. A member
 * that it writes or deletes by another key, or in a `with`, may have any name.
 */
function storedMembers(script: ts.SourceFile) {
  const [stored, inherited, deleted] = [new Set<string>(), new Set<string>(), new Set<string>()];
  let [storesAny, deletesAny] = [false, false];
  const note = (object: ts.Expression, name: string | undefined, deletes: boolean): void => {
    storesAny ||= name === undefined;
    deletesAny ||= deletes && name === undefined;
    if (name === undefined) return;
    stored.add(name);
    if (deletes) deleted.add(name);
    if (isMember(object) && literalFieldName(object) === "prototype") inherited.add(name);
  };
  const visit = (node: ts.Node): void => {
    if (isMember(node)) {
      const deletes = isDeleteOperand(node);
      if (deletes || isStoreTarget(node)) note(node.expression, literalFieldName(node), deletes);
    }
    storesAny ||= ts.isWithStatement(node) || (ts.isIdentifier(node) && COPIES_MEMBERS.has(node.text));
    // `Object.defineProperty(object, "name", …)` and its like in `Reflect`.
    if (ts.isCallExpression(node)) {
      const [object, key] = node.arguments;
      const callee = isMember(node.expression) ? literalFieldName(node.expression) : undefined;
      const name = key && ts.isStringLiteralLike(key) ? key.text : undefined;
      const changes = callee === DELETES_MEMBER || (callee !== undefined && STORES_MEMBER.has(callee));
      if (object && (name !== undefined || changes)) note(object, name, callee === DELETES_MEMBER);
    }
    ts.forEachChild(node, visit);
  };
  visit(script);
  return {
    inherited,
    stored,
    mayStore: (name: string) => storesAny || stored.has(name),
    mayDelete: (name: string) => deletesAny || deleted.has(name),
  };
}

const isMember = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
