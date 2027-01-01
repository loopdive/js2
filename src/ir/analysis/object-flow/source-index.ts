// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The names of a file: what is stored in them, and what code can reach them without spelling them. The files
// that are indexed together count as the whole program.
import type ts from "typescript";
import { realmCodeDeclaration } from "../../realm/realm-code.js";
import { isHoistedVar } from "../../functions/function-hoisting.js";
import { GLOBAL_CONSTANTS } from "../../../shared/ambient-intrinsics.js";
import { annexBDeclaringRange, enclosingVarScope } from "../../../shared/annexb-block-functions.js";
import {
  type IdentifierWrite,
  identifierWritesOf,
  isTypePosition,
  isStoreTarget,
} from "../../../shared/binding-writes.js";
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { isDeclaredGlobally } from "../../../shared/script-global-names.js";
import { isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE } from "./clock.js";
import { type DynamicCode, dynamicCodeOf, NO_DYNAMIC_CODE } from "./dynamic-code.js";
import { identifierIndex } from "../../../shared/callee-name-index.js";
import { isOnlyUsedBehind, isStoredBeforeRead, type LexicalDeclaration } from "./first-store.js";
import { Locals } from "./locals.js";
import { symbolNamed } from "./name-symbols.js";
import type { ProgramModules } from "./program-modules.js";
import { isAssignment, isDoneAtTop, runsInOrder, statementAtTop } from "./start-up.js";
import { storeWhereMissing } from "./store-where-missing.js";
import { NO_PARTS, variableParts } from "./variable-parts.js";

export type FunctionNode = ts.FunctionLikeDeclaration;
export type Binding = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
export type Solved = Binding | FunctionNode;

export const isBinding = (node: ts.Node): node is Binding =>
  api.isVariableDeclaration(node) || api.isParameter(node) || api.isBindingElement(node);

export type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

export const isAccess = (node: ts.Node): node is Access =>
  api.isPropertyAccessExpression(node) || api.isElementAccessExpression(node);

export const isFunction = (node: ts.Node | undefined): node is FunctionNode =>
  node !== undefined && api.isFunctionLike(node) && "body" in node && node.body !== undefined;

/** The function or file that `node`, a parameter, a `var` or a function declaration, binds its name in. */
function varScopeOf(node: ts.Node, isScript: boolean): ts.Node | null {
  if (api.isFunctionDeclaration(node))
    return isBlockFunction(node) && isStrictContext(node, !isScript) ? node.parent : enclosingVarScope(node);
  if (!isBinding(node) || !api.isIdentifier(node.name)) return null;
  const root = api.isBindingElement(node) ? api.walkUpBindingElementsAndPatterns(node) : node;
  if (api.isParameter(root)) return root.parent;
  const isVar = api.isVariableDeclarationList(root.parent) && isVarDeclarationList(root.parent);
  return isVar ? enclosingVarScope(root) : null;
}

const isBlockFunction = (fn: ts.FunctionDeclaration): boolean => annexBDeclaringRange(fn) !== null;

/**
 * Whether declarations of one name in one function are one binding at run time but not one symbol of the checker: a
 * function next to anything else, or two parameters. In sloppy code the function of a block is such a pair by itself.
 */
function isAmbiguous(declarations: readonly ts.Declaration[], isScript: boolean): boolean {
  const functions = declarations.filter(api.isFunctionDeclaration);
  return (
    (functions.length > 0 && declarations.length > 1) ||
    declarations.filter(api.isParameter).length > 1 ||
    functions.some((fn) => isBlockFunction(fn) && !isStrictContext(fn, !isScript))
  );
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** The parameters, `var`s and functions whose name the checker does not take for the one binding that it is. */
export function ambiguousDeclarations(source: ts.SourceFile, isScript: boolean): ReadonlySet<ts.Declaration> {
  const declared = new Map<ts.Node, Map<string, ts.Declaration[]>>();
  const visit = (node: ts.Node): void => {
    const scope = varScopeOf(node, isScript);
    const name = scope && (node as ts.FunctionDeclaration | Binding).name;
    // Not its source text: a function that the compiler adds stands at the place of another (#9018).
    if (scope && name && api.isIdentifier(name)) {
      if (!declared.has(scope)) declared.set(scope, new Map());
      push(declared.get(scope)!, name.text, node as ts.Declaration);
    }
    api.forEachChild(node, visit);
  };
  visit(source);
  const names = [...declared.values()].flatMap((each) => [...each.values()]);
  return new Set(names.filter((each) => isAmbiguous(each, isScript)).flat());
}

/** Every declaration and store of a file. */
function collect(source: ts.SourceFile, checker: ts.TypeChecker, isScript: boolean) {
  const stores = new Map<ts.Symbol, IdentifierWrite[]>();
  /** The names that the file stores in and that no file declares. */
  const undeclared = new Set<string>();
  /** The functions that use `arguments` in a way that may change their parameters, or only where `apply` is another. */
  const aliased = new Set<ts.Node>();
  const applying = new Set<ts.Node>();
  const nodes: Solved[] = [];
  const declarations: ts.NamedDeclaration[] = [];
  const texts = new Set<string>();
  let hasExports = false;
  const visit = (node: ts.Node, own: ts.Node | undefined): void => {
    if (isFunction(node) || (isBinding(node) && !isTypePosition(node))) nodes.push(node);
    if (isBinding(node) || isFunction(node) || api.isClassLike(node)) declarations.push(node);
    if (api.isStringLiteralLike(node)) texts.add(node.text);
    if (api.isExportSpecifier(node) || api.isExportAssignment(node) || isExported(node)) hasExports = true;
    if (
      api.isIdentifier(node) &&
      node.text === "arguments" &&
      own &&
      !isStrictContext(own, !isScript) &&
      !isTypePosition(node) &&
      mayWriteArguments(node)
    )
      (isApplied(node) ? applying : aliased).add(own);
    for (const write of identifierWritesOf(node)) {
      const symbol = symbolNamed(checker, write.target);
      if (symbol) push(stores, symbol, write);
      else undeclared.add(write.target.text);
    }
    if (api.isFunctionLike(node) && !api.isArrowFunction(node)) own = node;
    api.forEachChild(node, (child) => visit(child, own));
  };
  visit(source, undefined);
  const isCalled = ({ parent }: ts.Node): boolean =>
    api.isPropertyAccessExpression(parent) &&
    api.isCallExpression(parent.parent) &&
    parent.parent.expression === parent;
  const mentions = identifierIndex(source);
  if (!mentions.get("apply")?.every(isCalled)) for (const fn of applying) aliased.add(fn);
  const isProperty = (name: ts.Identifier): boolean =>
    api.isPropertyAccessExpression(name.parent) && name.parent.name === name;
  /** Some access may spell `f.caller`, which gives the function that called `f`. */
  const readsCaller = texts.has("caller") || mentions.get("caller")?.some(isProperty) === true;
  return { nodes, declarations, stores, undeclared, mentions, texts, readsCaller, aliased, hasExports };
}

export const hasModifier = (node: ts.Node, flag: ts.ModifierFlags): boolean =>
  api.canHaveModifiers(node) && (api.getCombinedModifierFlags(node as ts.Declaration) & flag) !== 0;

/** The `export` of a variable stands at its statement, so `hasModifier` does not see it. */
const isExported = (node: ts.Node): boolean =>
  (api.getCombinedModifierFlags(node as ts.Declaration) & api.ModifierFlags.Export) !== 0;

const isScope = (node: ts.Node): boolean =>
  api.isBlock(node) || api.isCaseBlock(node) || api.isFunctionLike(node) || api.isIterationStatement(node, false);

/** Anything but a read of `arguments`. */
function mayWriteArguments(node: ts.Identifier): boolean {
  const { parent } = node;
  if (api.isPropertyAccessExpression(parent)) return isStoreTarget(parent);
  if (api.isElementAccessExpression(parent) && parent.expression === node) return isStoreTarget(parent);
  return true;
}

/** `f.apply(self, arguments)`, where `f` gets the values and not the object. */
function isApplied(node: ts.Identifier): boolean {
  const { parent } = node;
  if (!api.isCallExpression(parent) || parent.arguments[1] !== node) return false;
  return api.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === "apply";
}

/** A start-up statement declares the `var`, which holds its value or an earlier one after that. */
export function isStoredByTopStatement(variable: ts.VariableDeclaration): boolean {
  const statement = variable.parent.parent;
  if (api.isVariableStatement(statement) && runsInOrder(statement.parent)) return true;
  const at = statementAtTop(variable);
  return at !== undefined && storeWhereMissing(at)?.target === variable.name;
}

/** (#10930) The first of `writes` that a start-up statement does for certain, as `x = 1;` after `var x;`. */
export function firstAssignmentAtTop(writes: readonly IdentifierWrite[] = []): ts.Node | undefined {
  return writes.map(({ target }) => target.parent).find((node) => isAssignment(node) && isDoneAtTop(node));
}

function indexSource(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  isScript: boolean,
  { hasScope, hasTexts }: DynamicCode,
  isAudit: boolean,
) {
  const index = collect(source, checker, isScript);
  const ambiguous = ambiguousDeclarations(source, isScript);
  /** Code can reach a name, or run a function, that the file does not spell out there. */
  const isDynamic = hasScope || (hasTexts && !isAudit) || index.readsCaller;

  /** (#9045) Whether it is a `var` or a function at the top of a script, which the global object has as a property. */
  const isGlobalProperty = (declaration: ts.NamedDeclaration): boolean =>
    isScript &&
    varScopeOf(declaration, isScript) === source &&
    isDeclaredGlobally(source, (declaration.name as ts.Identifier).text);

  /** Why code that does not spell the name may read or write it, if it may. */
  const hiddenName = (declaration: ts.NamedDeclaration): string | undefined => {
    if (ambiguous.has(declaration)) return "name that is declared twice";
    // `var NaN = 1` in a script finds the property of the global object, and stores nothing.
    if (isGlobalProperty(declaration) && GLOBAL_CONSTANTS.has((declaration.name as ts.Identifier).text))
      return "name of a global constant";
    const reason = "name that code the file does not spell out can reach";
    if (hasScope) return reason;
    if (!isScript || api.findAncestor(declaration.parent, api.isFunctionLike)) return undefined;
    return hasTexts ? reason : undefined;
  };

  const locals = new Locals(index.mentions, index.stores, checker);
  /** Whether only code that spells the name can use the variable or parameter. */
  const isPrivate = (declaration: ts.Declaration): boolean =>
    !isDynamic &&
    !index.aliased.has(declaration.parent) &&
    hiddenName(declaration as ts.NamedDeclaration) === undefined;
  const changing = [...index.stores.keys()].filter((symbol) => symbol.declarations?.every(isPrivate));
  const parts = isAudit ? NO_PARTS : variableParts(changing.flatMap((symbol) => locals.of(symbol) ?? []));

  /** A `var` that code may read before its first store. */
  const startsUndefined = (declaration: ts.VariableDeclaration): boolean => {
    const list = declaration.parent;
    if (!api.isVariableDeclarationList(list)) return false;
    if (api.isForInStatement(list.parent) || api.isForOfStatement(list.parent)) return isVarDeclarationList(list);
    if (declaration.initializer) {
      if (!isVarDeclarationList(list) || isStoredByTopStatement(declaration)) return false;
      const isLocal = api.isIdentifier(declaration.name) && api.findAncestor(declaration, api.isFunctionLike);
      if (!isLocal) return true;
      if (!isHoistedVar(declaration, checker)) return false;
    }
    const local = locals.declaredBy(declaration);
    return !local || !isStoredBeforeRead(declaration, local);
  };

  /** (#10808) Whether the declaration of the `let`, `const` or class in a function has run wherever code uses it. */
  const runsFirst = (declaration: LexicalDeclaration): boolean => {
    const local = isPrivate(declaration) ? locals.declaredBy(declaration) : undefined;
    return local !== undefined && isOnlyUsedBehind(declaration, local);
  };

  const isAtTop = (declaration: ts.Declaration): boolean =>
    varScopeOf(declaration, isScript) === source || !api.findAncestor(declaration.parent, isScope);

  return { ...index, isAtTop, isGlobalProperty, isDynamic, hiddenName, isPrivate, startsUndefined, runsFirst, parts };
}

/**
 * (#9165) The same for all files of a program. With `isAudit`, code that a text gives is reported by itself, and does
 * not count. (#10182) `runsDynamicCode`: false where no function with `functionsWithDynamicCode` is taken to run.
 */
export function indexSources(
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  isScript: boolean,
  modules: ProgramModules,
  { isAudit, runsDynamicCode }: { readonly isAudit: boolean; readonly runsDynamicCode: boolean },
) {
  const { sources, isEntryLast } = modules;
  const files = [...sources];
  // The runtime can invoke the evaluator during module initialization, before
  // exports become available. Follow its body and callees in the same fixed point.
  const dispatcher = realmCodeDeclaration(entry, files);
  const indexed = (source: ts.SourceFile) => {
    const dynamic = runsDynamicCode ? dynamicCodeOf(source, isScript) : NO_DYNAMIC_CODE;
    return indexSource(source, checker, isScript, dynamic, isAudit);
  };
  const bySource = new Map(files.map((source) => [source, indexed(source)]));
  const all = [...bySource.values()];
  const indexOf = (node: ts.Node) => bySource.get(node.getSourceFile())!;
  const isOfEntry = (node: ts.Node): boolean => node.getSourceFile() === entry;
  return {
    nodes: all.flatMap(({ nodes }) => nodes),
    declarations: all.flatMap(({ declarations }) => declarations),
    stores: new Map(all.flatMap(({ stores }) => [...stores])),
    undeclared: new Set(all.flatMap(({ undeclared }) => [...undeclared])),
    parts: {
      of: new Map(all.flatMap(({ parts }) => [...parts.of])),
      all: new Map<object, readonly [object, ...object[]]>(all.flatMap(({ parts }) => [...parts.all])),
    },
    aliased: new Set(all.flatMap(({ aliased }) => [...aliased])),
    hasExports: all.some(({ hasExports }) => hasExports),
    isDynamic: all.some(({ isDynamic }) => isDynamic),
    isDynamicOnlyElsewhere: (source: ts.SourceFile): boolean =>
      all.some(({ isDynamic }) => isDynamic) && bySource.get(source)?.isDynamic === false,
    isAtTop: (declaration: ts.Declaration): boolean => indexOf(declaration).isAtTop(declaration),
    isGlobalProperty: (declaration: ts.Declaration): boolean => indexOf(declaration).isGlobalProperty(declaration),
    hiddenName: (declaration: ts.Declaration): string | undefined => indexOf(declaration).hiddenName(declaration),
    /** Code spells it, as a name or as a text. */
    isMentioned: (name: string): boolean => all.some(({ mentions, texts }) => mentions.has(name) || texts.has(name)),
    /** (#10165) No code spells the name but the declaration itself. */
    isMentionedOnce: (name: ts.Identifier): boolean =>
      all.every(
        ({ mentions, texts }) =>
          !texts.has(name.text) && (mentions.get(name.text) ?? []).every((each) => each === name),
      ),
    isPrivate: (declaration: ts.Declaration): boolean => indexOf(declaration).isPrivate(declaration),
    runsFirst: (declaration: LexicalDeclaration): boolean => indexOf(declaration).runsFirst(declaration),
    startsUndefined: (variable: ts.VariableDeclaration): boolean => indexOf(variable).startsUndefined(variable),
    /** Code gets it that does not import it by its name. */
    isExported: (declaration: ts.Declaration): boolean =>
      declaration === dispatcher ||
      (isOfEntry(declaration) ? isExported(declaration) : modules.isHandedOut(declaration)),
    /** Other code gets an export of the entry once the program has run; one of another module before that. */
    exportedSince: (at: ts.Node): number =>
      at !== dispatcher && isOfEntry(at) && isEntryLast ? AFTER_THE_FILE : BEFORE_THE_FILE,
  };
}
