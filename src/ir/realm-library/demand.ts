// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8373) Which realm libraries a program needs, those one of whose keys its code names, and whether they can join it. */
import { ts } from "../../ts-api.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { identifierValueSymbol, isNonReferenceName } from "../../shared/binding-writes.js";
import { isModuleInitVarList } from "../../shared/var-declaration-lists.js";
import { makeIrAmbientBindingPredicate } from "../modules/module-bindings.js";
import { moduleDeclares } from "../modules/module-declares.js";
import { keysBesideGlobalObject } from "../realm/keys-beside-global-object.js";
import { programParts } from "./program-parts.js";

/** A built-in written in JavaScript: what it adds to the realm, not where its code comes from. */
export interface RealmLibrary {
  readonly name: string;
  /** The properties of the global object it defines. */
  readonly globals: readonly string[];
  /** The keys it defines on objects the realm already holds (`Date.prototype.toTemporalInstant`). */
  readonly members: readonly string[];
}

/**
 * Whether the code of `file` names a key of `library`: a global by an identifier the program declares nowhere but as a
 * Script's `var`, or by a literal beside the global object; any key as a member name; a member by its literal, which no
 * other data spells. A key computed at run time does not count: such a read stops by name, as for every built-in the
 * realm does not hold.
 */
export function namesLibrary(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  scriptGoal: boolean,
  { globals, members }: RealmLibrary,
): boolean {
  const keys = new Set([...globals, ...members]);
  if (!file.text.includes("\\") && ![...keys].some((key) => file.text.includes(key))) return false;
  // A Script's function of the name replaces the property (§16.1.7), so there is no library left to read.
  if (scriptGoal && globals.some((name) => moduleDeclares(file, name, true) || annexBWritesScriptBinding(file, name)))
    return false;
  const visit = (node: ts.Node): boolean =>
    keysBesideGlobalObject(node).some((key) => keys.has(key)) ||
    (ts.isStringLiteralLike(node) && (isElementKey(node) ? keys.has(node.text) : members.includes(node.text))) ||
    (ts.isIdentifier(node) &&
      keys.has(node.text) &&
      (isMemberKey(node) || (globals.includes(node.text) && readsGlobal(checker, node, scriptGoal)))) ||
    ts.forEachChild(node, visit) === true;
  return visit(file);
}

const isElementKey = (node: ts.Expression): boolean =>
  ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node;

/** `o.k`, `{ k } = o`, `{ k: x } = o`: a property of some object is read or written by this name. */
function isMemberKey(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) &&
      ts.isObjectBindingPattern(parent.parent) &&
      (parent.propertyName ?? parent.name) === node) ||
    ts.isShorthandPropertyAssignment(parent)
  );
}

function readsGlobal(checker: ts.TypeChecker, node: ts.Identifier, scriptGoal: boolean): boolean {
  if (isNonReferenceName(node)) return false;
  const declared = identifierValueSymbol(checker, node)?.declarations?.filter(
    (declaration) => !declaration.getSourceFile().isDeclarationFile,
  );
  return (
    !declared?.length ||
    (scriptGoal &&
      declared.every(
        (declaration) =>
          ts.isVariableDeclaration(declaration) && isModuleInitVarList(declaration.parent, "with-for-in-of-heads"),
      ))
  );
}

/**
 * A global a library among `sources` reads that a Script of the program declares (`var Math`). The checker has one
 * global scope for both, so the library would read the program's binding instead of the realm's built-in.
 */
export function redeclaredLibraryGlobal(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): string | undefined {
  const [own, ...libraries] = programParts(sources);
  // An expando store (`Math.k = v`) also counts as a declaration, but it binds nothing.
  const isRealmGlobal = makeIrAmbientBindingPredicate(checker, "every-but-expando");
  const visit = (node: ts.Node): string | undefined =>
    ts.isIdentifier(node) &&
    !isNonReferenceName(node) &&
    identifierValueSymbol(checker, node)?.declarations?.some(({ parent }) => own.includes(parent.getSourceFile())) &&
    !isRealmGlobal(node)
      ? node.text
      : ts.forEachChild(node, visit);
  return libraries
    .flat()
    .map(visit)
    .find((name) => name !== undefined);
}
