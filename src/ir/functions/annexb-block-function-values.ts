// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7372 slice 2a) Annex B block functions of a script on the Prepared path (§B.3.2.2, §B.3.3). A sloppy
 * `{ function f() {} }` at script level has two bindings:
 *   - its block binding, a lexical binding of the declaring scope (a Block, a `switch`'s CaseBlock, or an `if` clause)
 *     that BlockDeclarationInstantiation sets to a new function object when the scope is entered;
 *   - where §B.3.2.2 allows it (`writesVar`, `shared/annexb-block-functions.ts`), a script `var` of the same name,
 *     `undefined` from instantiation, set to the block binding's current value when the declaration is evaluated.
 *
 * Both are homes in the dynamic carrier, numbered after the script's
 * declarations and F1b's function values. A loop can reuse the block home if its references stay within one entry.
 * Entering the block still creates a fresh function object. The checker binds a sloppy block function to its
 * file, so one symbol stands for both bindings: {@link BlockFunctionHomes.resolve} splits a reference by position.
 *
 * (#7372 2a-3) Where the script already declares the name (a `var`, or a top-level function), the var binding is that
 * declaration's home: its dynamic script-var home, or F1b's function value home, which the evaluation's write makes
 * mutable (`preparedBindingRewritten` counts it, `annexBWritesScriptBinding`).
 *
 * Refused by name here: a function the dynamic closure route does not take (typed, defaulted or rest parameters), a
 * built-in global's name (the global object already has the property, whose value a read before the block sees), a
 * name whose existing script binding has no dynamic home, duplicate declarations in strict code, a generator or
 * async function, a re-entered block whose binding is observable across entries, and a checker-bound read the var
 * binding does not cover.
 */
import { ts } from "../../ts-api.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { irModuleGlobalBindingId } from "../abi-bindings.js";
import { annexBBlockFunctions, scopeBindsName, type AnnexBBlockFunction } from "../../shared/annexb-block-functions.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import {
  declarationValueBindings,
  moduleInitDynamicHome,
  type FunctionValueGlobal,
  type ValueDeclaration,
} from "./function-declaration-values.js";
import { moduleBindingDeclarationOrder } from "../modules/module-init-vars.js";
import type { ScriptVarModel } from "../../shared/var-declaration-lists.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { IrSourceId, IrUnitId } from "../identity.js";
import { irDynamic } from "../nodes.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { IrModuleInitBindingIntent } from "../program/startup.js";
import { REALM_GLOBAL_NAMES } from "../program/builtin-prototype-keys.js";

/** The Annex B block functions of a single-script program; an ES module or several sources have none on this path. */
export function scriptBlockFunctions(sourceFiles: readonly ts.SourceFile[]): readonly AnnexBBlockFunction[] {
  const source = sourceFiles[0]!;
  return sourceFiles.length === 1 && !ts.isExternalModule(source) ? annexBBlockFunctions(source) : [];
}

/**
 * (#8143) The Script's Annex B block functions whose new var binding (`varNames`) is a property of the global object,
 * as an observed Script `var`'s is (`script-var-properties.ts`): its names, the declarations it `owns`, and the
 * references it `resolves`, those `blockFunctionReference` gives the var binding.
 */
export function blockVarProperties(
  checker: ts.TypeChecker,
  script: ts.SourceFile,
  observed: (name: string) => boolean,
) {
  const functions = scriptBlockFunctions([script]);
  const names = new Set(varNames(functions).filter(observed));
  return {
    names,
    owns: (node: ts.Node) =>
      ts.isFunctionDeclaration(node) &&
      functions.some((entry) => entry.declaration === node && names.has(node.name!.text)),
    resolves: (node: ts.Identifier) =>
      names.has(node.text) && blockFunctionReference(functions, node, identifierValueSymbol(checker, node)) === "var",
  };
}

/** The block's reused home is safe only while references cannot outlive one entry. */
function needsPerEntryBlockHome(entry: AnnexBBlockFunction): boolean {
  const { name } = entry.declaration;
  if (ts.findAncestor(entry.declaration.parent, ts.isWithStatement)) return true;
  const visit = (node: ts.Node, deferred: boolean): boolean => {
    if (ts.isWithStatement(node)) return true;
    if (ts.isCallExpression(node)) {
      const callee = skipTransparentExpressions(node.expression);
      if (ts.isIdentifier(callee) && callee.text === "eval") return true;
    }
    // A name in a nested function or class may be read or written after the loop enters again.
    if (deferred && ts.isIdentifier(node) && node !== name && node.text === name.text) return true;
    const childDeferred = deferred || ts.isFunctionLike(node) || ts.isClassLike(node);
    return ts.forEachChild(node, (child) => visit(child, childDeferred) || undefined) === true;
  };
  return visit(entry.scope, false);
}

/** Refuse by name each block function this slice does not model (module doc). */
function refuseUnmodelled(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  functions: readonly AnnexBBlockFunction[],
  dynamicClosure: (declaration: ts.FunctionDeclaration) => boolean,
): void {
  // The global object's own properties: the realm's built-ins and every global the lib declares.
  const libGlobals = new Set(
    checker
      .getSymbolsInScope(source, ts.SymbolFlags.Value)
      .filter((symbol) => symbol.declarations?.some((declaration) => declaration.getSourceFile().isDeclarationFile))
      .map((symbol) => symbol.name),
  );
  for (const entry of functions) {
    const { declaration, scope } = entry;
    const name = declaration.name.text;
    if (declaration.asteriskToken || ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async)
      refuse(name, "is a generator or async function");
    if (
      ts.findAncestor(declaration.parent, (node) => ts.isIterationStatement(node, false)) &&
      needsPerEntryBlockHome(entry)
    )
      refuse(name, "is in a loop body");
    if (REALM_GLOBAL_NAMES.has(name) || libGlobals.has(name) || name === "undefined")
      refuse(name, "shadows a built-in global");
    if (
      isStrictContext(declaration.parent) &&
      functions.some((other) => other !== entry && other.scope === scope && other.declaration.name.text === name)
    )
      refuse(name, "is declared twice in one scope");
    if (!dynamicClosure(declaration)) refuse(name, "is outside the dynamic closure subset");
  }
}

function refuse(name: string, why: string): never {
  throw new IrUnsupportedError("type-resolution-unsupported", "build", `Annex B block function '${name}' ${why}`);
}

/** The first ordinal of the homes: after the script's declarations and F1b's function values. */
export function blockFunctionFirstOrdinal(
  sourceFile: ts.SourceFile,
  declarationValues: readonly ValueDeclaration[],
  model: ScriptVarModel,
): number {
  return moduleBindingDeclarationOrder(sourceFile, model).length + declarationValues.length;
}

/** The names whose var binding is new, one per name some declaration writes and nothing else declares. */
function varNames(functions: readonly AnnexBBlockFunction[]): readonly string[] {
  const fresh = functions.filter((entry) => entry.writesVar && !entry.varExists);
  return [...new Set(fresh.map((entry) => entry.declaration.name.text))];
}

/** A new var binding's first declaration, which names it (`scriptVarProperties`'s `owns`). */
function firstDeclaration(functions: readonly AnnexBBlockFunction[], name: string): ts.FunctionDeclaration {
  return functions.find((entry) => entry.declaration.name.text === name)!.declaration;
}

/** (#8143) Whether a declaration's var binding is a property of the global object, not a home. */
export type OwnsVarProperty = (declaration: ts.FunctionDeclaration) => boolean;

/**
 * The startup bindings of the homes, numbered from `firstOrdinal`: each declaration's block binding in source order,
 * then each var binding, (#8143) which is a Script property with no global where `ownsVar`.
 */
export function blockFunctionBindings(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  functions: readonly AnnexBBlockFunction[],
  firstOrdinal: number,
  ownsVar: OwnsVarProperty = () => false,
): IrModuleInitBindingIntent[] {
  const firstOfEach = varNames(functions).map((name) => firstDeclaration(functions, name));
  const vars = declarationValueBindings(sourceFile, sourceId, firstOfEach, firstOrdinal + functions.length);
  return [
    ...declarationValueBindings(
      sourceFile,
      sourceId,
      functions.map((entry) => entry.declaration),
      firstOrdinal,
      "block-function",
    ),
    ...vars.map((binding, index) =>
      ownsVar(firstOfEach[index]!)
        ? Object.freeze({ ...binding, objectProperty: true as const, globalBindingId: null })
        : binding,
    ),
  ];
}

/** A declaration's two homes, as from-ast stores them. */
export interface BlockFunctionHomeRefs {
  readonly block: ModuleBindingGlobal;
  /** The var binding the evaluation writes: its home, or (#8143) `"property"`, the global object's property. */
  readonly var: ModuleBindingGlobal | "property" | undefined;
}

/** The homes of a script's block functions: their globals, and which one a reference means. */
export interface BlockFunctionHomes {
  readonly globals: readonly FunctionValueGlobal[];
  readonly homesOf: (declaration: ts.FunctionDeclaration) => BlockFunctionHomeRefs | undefined;
  /**
   * The home a reference to a block function's symbol means: the block binding of the innermost declaring scope that
   * contains it, else the var binding. An unresolved reference outside both uses ordinary global lookup.
   */
  readonly resolve: (node: ts.Identifier, symbol: ts.Symbol | undefined) => FunctionValueGlobal | undefined;
}

export function blockFunctionHomes(
  functions: readonly AnnexBBlockFunction[],
  sourceId: IrSourceId,
  moduleInit: IrUnitId,
  firstOrdinal: number,
  existing: (name: string) => FunctionValueGlobal | undefined,
  ownsVar: OwnsVarProperty,
): BlockFunctionHomes {
  const home = (ordinal: number, adapterName: string) =>
    moduleInitDynamicHome(moduleInit, sourceId, irModuleGlobalBindingId(sourceId, ordinal), adapterName, {
      type: irDynamic(),
      mutable: true,
    });
  const blocks = new Map(
    functions.map((entry, index) => [
      entry,
      home(firstOrdinal + index, blockHomeName(entry.declaration.name.text, index)),
    ]),
  );
  // The inventory retains one ordinal per declaration. BlockDeclarationInstantiation
  // initializes one binding per name in source order. Every evaluation, including
  // an earlier case clause, copies the current value of that same binding.
  const blockOf = (entry: AnnexBBlockFunction) => {
    const first = functions.find(
      (other) => other.scope === entry.scope && other.declaration.name.text === entry.declaration.name.text,
    );
    return blocks.get(first ?? entry)!;
  };
  const fresh = varNames(functions);
  const properties = new Set(fresh.filter((name) => ownsVar(firstDeclaration(functions, name))));
  const vars = new Map(
    fresh.flatMap((name, index) =>
      properties.has(name) ? [] : [[name, home(firstOrdinal + functions.length + index, name)] as const],
    ),
  );
  const varHome = (name: string) => vars.get(name) ?? existing(name);
  const entryOf = (declaration: ts.FunctionDeclaration) => functions.find((entry) => entry.declaration === declaration);
  return {
    globals: [...blocks.values(), ...vars.values()],
    homesOf: (declaration) => {
      const entry = entryOf(declaration);
      if (!entry) return undefined;
      const name = entry.declaration.name.text;
      const written = !entry.writesVar ? undefined : properties.has(name) ? "property" : varHome(name)?.binding;
      return { block: blockOf(entry).binding, var: written };
    },
    resolve: (node, symbol) => {
      const reference = blockFunctionReference(functions, node, symbol);
      if (reference === undefined) return undefined;
      if (reference !== "var") return blockOf(reference);
      if (properties.has(node.text)) return undefined;
      return varHome(node.text) ?? (symbol ? refuse(node.text, "is read where no binding of it exists") : undefined);
    },
  };
}

/**
 * The binding a reference to a block function's name means: the block binding of the innermost declaring scope that
 * contains it, else `"var"`, the var binding; undefined where it names no block function. The compiler's checker binds
 * a block function to its block: a reference outside every declaring scope has no symbol, and is a reference to the
 * global of its name.
 */
export function blockFunctionReference(
  functions: readonly AnnexBBlockFunction[],
  node: ts.Identifier,
  symbol: ts.Symbol | undefined,
): AnnexBBlockFunction | "var" | undefined {
  const own = functions.filter((entry) =>
    symbol
      ? symbol.declarations?.includes(entry.declaration)
      : entry.declaration.name.text === node.text && !boundInEnclosingFunction(node),
  );
  if (own.length === 0) return undefined;
  const covering = own.filter((entry) => node.pos >= entry.scope.pos && node.end <= entry.scope.end);
  return covering.sort((a, b) => b.scope.pos - a.scope.pos)[0] ?? "var";
}

/**
 * A block home's adapter name, the key its storage is found by. `#` cannot occur in a binding's name (a private name
 * is no binding), so no source identifier collides with it.
 */
function blockHomeName(name: string, index: number): string {
  return `${name}#block${index}`;
}

/**
 * Whether a function enclosing the symbol-less reference `node` binds its name itself (a parameter, a `var`, a
 * declaration, an Annex B block function of its own): then the reference is not to the script's binding.
 */
function boundInEnclosingFunction(node: ts.Identifier): boolean {
  for (let scope = node.parent; !ts.isSourceFile(scope); scope = scope.parent) {
    if (
      opensVarScope(scope) &&
      (scopeBindsName(scope, node.text) ||
        annexBBlockFunctions(scope).some((entry) => entry.declaration.name.text === node.text))
    )
      return true;
  }
  return false;
}

/**
 * The homes of the program's block functions, when it has any (its only own source is a script), after refusing the
 * unmodelled ones. The caller owns the refusals' diagnostics (the script's module-init).
 */
export function scriptBlockFunctionHomes(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  identity: Pick<IrPlanningIdentityContext, "sourceIdBySourceFile" | "moduleInitUnitIdBySourceFile">,
  contracts: {
    readonly blockFunctions: readonly AnnexBBlockFunction[];
    readonly declarationValues: readonly ValueDeclaration[];
    readonly resolver: { readonly dynamicClosureSignature?: (expression: ts.FunctionLikeDeclaration) => unknown };
    readonly scriptVarProperties?: { readonly owns: OwnsVarProperty };
  },
  globals: ReadonlyMap<ts.Declaration, FunctionValueGlobal>,
): BlockFunctionHomes | undefined {
  const { blockFunctions } = contracts;
  const source = sourceFiles[0]!;
  // A script binding's home by its name: a script `var`'s, or F1b's for a top-level function.
  const existing = (name: string) =>
    [...globals].find(
      ([declaration]) =>
        declaration.getSourceFile() === source &&
        (ts.isVariableDeclaration(declaration) || ts.isFunctionDeclaration(declaration)) &&
        declaration.name !== undefined &&
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === name,
    )?.[1];
  if (blockFunctions.length === 0) return undefined;
  refuseUnmodelled(
    checker,
    source,
    blockFunctions,
    (fn) => contracts.resolver.dynamicClosureSignature?.(fn) !== undefined,
  );
  for (const { declaration, writesVar, varExists } of blockFunctions) {
    if (writesVar && varExists && existing(declaration.name.text)?.binding.type.kind !== "dynamic")
      refuse(declaration.name.text, "shares its name with a script binding that has no dynamic home");
  }
  return blockFunctionHomes(
    blockFunctions,
    identity.sourceIdBySourceFile.get(source)!,
    identity.moduleInitUnitIdBySourceFile.get(source)!,
    blockFunctionFirstOrdinal(
      source,
      contracts.declarationValues.filter((value) => value.getSourceFile() === source),
      "with-for-in-of-heads",
    ),
    existing,
    (declaration) => contracts.scriptVarProperties?.owns(declaration) === true,
  );
}
