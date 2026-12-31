// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8373) Which realm libraries a program needs, those one of whose keys its code names, and whether they can join it. */
import { ts } from "../../ts-api.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import {
  identifierValueSymbol,
  isExpandoSymbol,
  isJsPropertyDeclarationTarget,
  isNonReferenceName,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { takenPropertyName } from "../bindings/destructuring-pattern-shape.js";
import { planTopLevelThis } from "../functions/this-binding.js";
import { moduleDeclares } from "../modules/module-declares.js";
import { moduleBindingLexicalFlags, moduleInitBindings } from "../modules/module-init-vars.js";
import { globalObjectEscapesAt, globalFunctionThisBinder } from "../realm/global-object-escape.js";
import { libraryGlobals, ownSources, programParts } from "./program-parts.js";

/** A built-in written in JavaScript: what it adds to the realm, not where its code comes from. */
export interface RealmLibrary {
  readonly name: string;
  /** The properties of the global object it defines. */
  readonly globals: readonly string[];
  /** The keys it defines on objects the realm already holds (`Date.prototype.toTemporalInstant`). */
  readonly members: readonly string[];
  /** (#9628) The global that holds the members: a program that does not name it means others by their names. */
  readonly holder?: string;
  /** (#9264) Too much code to join on a guess: a name in a text that the program composes at run time brings it not. */
  readonly isLarge?: true;
  /** (#9315) Its code may freeze the realm's built-ins while the program runs. */
  readonly freezesBuiltIns?: true;
  /** (#10218) Whether a source needs it that names none of its keys. */
  readonly isNeededBy?: (source: ts.SourceFile) => boolean;
  /**
   * (#10137) It is proven that its code changes nothing of the realm but its `globals` and `members`, and gives a program
   * no built-in object that the program does not name. It reads the global object only by names that its text spells.
   */
  readonly leavesBuiltIns?: boolean;
}

/** What a program does with the global object. */
export interface GlobalObjectUse {
  /** The names of global objects that the realm lacks. */
  readonly absent: ReadonlySet<string>;
  /** Whether any file uses it as a value; asked only for a name that then may be its key. */
  readonly isHeld: () => boolean;
}

/**
 * Whether the code of `entry` or of its literal dynamic-code `texts` names a key of `library`: a global by an
 * identifier the entry declares nowhere but as a Script's `var`, or as a key of the global object; a member as the
 * name of any property or by its literal, and a global so where the program holds the global object as a value
 * (`isHeld`). A key that is computed at run time (`"Tem" + "poral"`) names nothing: such a program sees a realm
 * without the library. For a large library so does data that is a part of texts only. (#9312) Nor does a property of an
 * `absent` global object name one.
 */
export function namesLibrary(
  checker: ts.TypeChecker,
  entry: ts.SourceFile,
  texts: readonly ts.SourceFile[],
  scriptGoal: boolean,
  { globals, members, isLarge, isNeededBy }: RealmLibrary,
  { absent, isHeld }: GlobalObjectUse,
): boolean {
  if (isNeededBy?.(entry)) return true;
  // Most modules mention no key. Include all globals in the cheap test so we
  // can defer even the script declaration checks until a spelling is possible.
  const possible = ({ text }: ts.SourceFile) =>
    text.includes("\\") || globals.some((key) => text.includes(key)) || members.some((key) => text.includes(key));
  if (!possible(entry) && !texts.some(possible)) return false;
  // A Script's function of the name replaces the property (§16.1.7): of that global there is nothing left to read.
  const keys = new Set([...globals.filter((name) => !(scriptGoal && moduleDeclares(entry, name, true))), ...members]);
  const files = [entry, ...texts];
  const namesKey = (node: ts.Node): boolean => {
    if (!(ts.isStringLiteralLike(node) || ts.isIdentifier(node)) || !keys.has(node.text)) return false;
    // The name of a property, or data that code may use as one.
    const isKey = isPropertyKey(node) || ts.isStringLiteralLike(node) || definesProperty(node);
    if (isKey && mayBeKey(node) && !(isLarge && isPartOfTexts(node, files))) return true;
    return ts.isIdentifier(node) && globals.includes(node.text) && readsGlobal(checker, entry, node, scriptGoal);
  };
  const mayBeKey = (node: ts.Identifier | ts.StringLiteralLike): boolean =>
    members.includes(node.text) || isKeyOfGlobalObject(node) || (!isMemberOf(node, absent) && isHeld());
  const visit = (node: ts.Node): boolean => namesKey(node) || ts.forEachChild(node, visit) === true;
  return files.some(visit);
}

/**
 * (#9628) Whether a file of the program or a text in `texts` names the realm's global `name`: by an identifier that the
 * program does not declare, by the name of a property or by its literal.
 */
export function namesGlobal(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
  texts: readonly ts.SourceFile[],
  name: string,
): boolean {
  const visit = (node: ts.Node): boolean => {
    if (ts.isStringLiteralLike(node)) return node.text === name;
    if (!ts.isIdentifier(node) || node.text !== name) return ts.forEachChild(node, visit) === true;
    if (isNonReferenceName(node)) return isPropertyKey(node);
    return texts.includes(node.getSourceFile()) || !ownDeclarations(checker, node).length;
  };
  return [...files, ...texts].some((file) => (file.text.includes(name) || file.text.includes("\\")) && visit(file));
}

/**
 * (#9264) `{ source: "Map" }` where the program names `source` only in object literals and to add it to something
 * (`"return " + row.source`): the literal is a part of texts, whose names are computed at run time.
 */
function isPartOfTexts(node: ts.Node, files: readonly ts.SourceFile[]): boolean {
  const { parent } = node;
  if (!ts.isPropertyAssignment(parent) || parent.initializer !== node || !ts.isIdentifier(parent.name)) return false;
  const { text } = parent.name;
  let isAdded = false;
  const isOtherUse = (name: ts.Node): boolean => {
    if (!(ts.isIdentifier(name) || ts.isStringLiteralLike(name)) || name.text !== text)
      return ts.forEachChild(name, isOtherUse) === true;
    if (ts.isPropertyAccessExpression(name.parent) && name.parent.name === name && isAddend(name.parent))
      return !(isAdded = true);
    return (
      !(ts.isPropertyAssignment(name.parent) && name.parent.name === name) || takenPropertyName(name.parent) === name
    );
  };
  return !files.some(isOtherUse) && isAdded;
}

function isAddend(node: ts.Expression): boolean {
  const { parent } = outermostParenthesized(node);
  return ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken;
}

const topLevelThis = planTopLevelThis();

/** `globalThis`, or a Script's `this`. */
export const isGlobalObject = (node: ts.Node): boolean =>
  (ts.isIdentifier(node) && node.text === "globalThis") || topLevelThis(node as ts.Expression) === "script";

const mayBeGlobalObject = (node: ts.Node): boolean =>
  isGlobalObject(node) || globalFunctionThisBinder(node) !== undefined;

/** `globalThis.k`, `globalThis["k"]`. */
const isKeyOfGlobalObject = ({ parent }: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
  mayBeGlobalObject(skipOuterExpressions(parent.expression));

/** Whether the code below `node` uses an `isGlobal` object where a key that it does not spell may be read from it. */
export function holdsGlobalObject(
  node: ts.Node,
  isGlobal: (node: ts.Node) => boolean,
  passesToInstanceTests = true,
): boolean {
  if (isGlobal(node)) {
    const { parent } = outermostParenthesized(node as ts.Expression);
    // (#9264) `this instanceof C`, a constructor's test for a call without `new`, runs no code but a @@hasInstance.
    const spellsItsKeys =
      ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent) ||
      (!passesToInstanceTests && isInstanceTest(parent));
    if (!spellsItsKeys || globalObjectEscapesAt(node as ts.Expression, () => true)) return true;
  }
  return ts.forEachChild(node, (child) => holdsGlobalObject(child, isGlobal, passesToInstanceTests)) === true;
}

/** Whether any of `files` uses the global object as a value. */
export function holdsGlobalObjectIn(files: readonly ts.SourceFile[]): boolean {
  const passesToInstanceTests = files.some(({ text }) => text.includes("hasInstance"));
  return files.some((file) => holdsGlobalObject(file, mayBeGlobalObject, passesToInstanceTests));
}

const isInstanceTest = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword;

/** `o.k`, `o["k"]`, `{ k } = o`, `{ k: x } = o`: a property of some object is read or written by this name. */
function isPropertyKey(node: ts.Identifier | ts.StringLiteralLike): boolean {
  const name = ts.isComputedPropertyName(node.parent) ? node.parent : node;
  const { parent } = name;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === name;
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === name && !ts.isIdentifier(name);
  return takenPropertyName(parent) === name;
}

/** `window.k` for a `window` of `objects`. */
const isMemberOf = ({ parent }: ts.Node, objects: ReadonlySet<string>): boolean =>
  ts.isPropertyAccessExpression(parent) && ts.isIdentifier(parent.expression) && objects.has(parent.expression.text);

/** `{ k: v }`, `{ k() {} }`, `class { k; }`: enumeration hands the name to code as a string. */
const definesProperty = (node: ts.Identifier): boolean =>
  (ts.isObjectLiteralElement(node.parent) || ts.isClassElement(node.parent)) && node.parent.name === node;

/** The declarations of the name `node` in the program itself. */
const ownDeclarations = (checker: ts.TypeChecker, node: ts.Identifier): readonly ts.Declaration[] =>
  identifierValueSymbol(checker, node)?.declarations?.filter(
    (declaration) => !declaration.getSourceFile().isDeclarationFile && !isJsPropertyDeclarationTarget(declaration),
  ) ?? [];

function readsGlobal(checker: ts.TypeChecker, entry: ts.SourceFile, node: ts.Identifier, scriptGoal: boolean): boolean {
  if (isNonReferenceName(node)) return false;
  // A text is not in the checker's program yet: any reference of the name there may be to the global.
  if (node.getSourceFile() !== entry) return true;
  const declared = ownDeclarations(checker, node);
  return !declared.length || (scriptGoal && declared.every((declaration) => isScriptVar(entry, declaration)));
}

/** The `var`s of `script`: their names and declarations. */
export const scriptVarEntries = (script: ts.SourceFile) =>
  script.statements
    .flatMap((statement) => moduleInitBindings(statement, "with-for-in-of-heads"))
    .flatMap((entry) => ("name" in entry && moduleBindingLexicalFlags(entry.declaration) === 0 ? [entry] : []));

const isScriptVar = (script: ts.SourceFile, node: ts.Declaration): boolean =>
  scriptVarEntries(script).some(({ declaration }) => declaration === node);

/** Whether `node` surely runs while its module starts, class static blocks included: in no function and no field. */
const runsAtStart = (node: ts.Node): boolean =>
  ts.findAncestor(node, (outer) => ts.isFunctionLike(outer) || ts.isPropertyDeclaration(outer)) === undefined;

/**
 * Why a library among `sources` cannot join the program, if so. The checker has one global scope for both: a library
 * would read a Script's binding (`var Math`) instead of the realm's built-in. (#9776) What the program only stores in
 * another library's global (`globalThis.performance = …`) a library that reads it while it starts does not see. And of a
 * library's own global a Script's declaration shares the property only as a top-level `var x` statement.
 */
export function libraryConflict(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  scriptGoal: boolean,
): string | undefined {
  const own = ownSources(sources);
  const globals = libraryGlobals(sources);
  /** The name of a library's own global, taken before any store of the program. */
  const readsLibraryValue = (node: ts.Identifier, symbol: ts.Symbol): boolean =>
    globals.includes(node.text) && isExpandoSymbol(symbol) && runsAtStart(node);
  const readsProgramValue = (node: ts.Identifier): boolean => {
    const symbol = identifierValueSymbol(checker, node);
    const byProgram = (declaration: ts.Declaration): boolean =>
      own.includes(declaration.getSourceFile()) && !isJsPropertyDeclarationTarget(declaration);
    return symbol?.declarations?.some(byProgram) === true && !readsLibraryValue(node, symbol);
  };
  const declaredByProgram = (node: ts.Node): string | undefined =>
    ts.isIdentifier(node) && !isNonReferenceName(node) && readsProgramValue(node)
      ? node.text
      : ts.forEachChild(node, declaredByProgram);
  for (const library of programParts(sources).slice(1).flat()) {
    const name = declaredByProgram(library);
    if (name !== undefined) return `the program declares ${name}, a global a realm library reads`;
  }
  return globalConflict(entry, globals, scriptGoal);
}

/** Why `entry` cannot have libraries that define `globals`, if so. */
export function globalConflict(
  entry: ts.SourceFile,
  globals: readonly string[],
  scriptGoal: boolean,
): string | undefined {
  const name = scriptGoal ? globals.find((global) => declaresUnshared(entry, global)) : undefined;
  return (
    name && `the program declares ${name}, a realm library's global, in a form that has no storage in the realm yet`
  );
}

const isStatementVar = (script: ts.SourceFile, { parent: { parent } }: ts.Node): boolean =>
  ts.isVariableStatement(parent) && parent.parent === script;

const declaresUnshared = (script: ts.SourceFile, global: string): boolean =>
  moduleDeclares(script, global, true) ||
  annexBWritesScriptBinding(script, global) ||
  scriptVarEntries(script).some(
    ({ name, declaration }) => name.text === global && !isStatementVar(script, declaration),
  );
