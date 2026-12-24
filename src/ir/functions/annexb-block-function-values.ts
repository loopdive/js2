// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7372 slice 2a) The var bindings of a script's Annex B block functions on the Prepared path (§B.3.2.2, §B.3.3). A
 * sloppy `{ function f() {} }` at script level has two bindings:
 *   - its block binding, a cell of the declaring scope as in function code (`hoistBlockFunctions` in from-ast);
 *   - where §B.3.2.2 allows it (`writesVar`, `shared/annexb-block-functions.ts`), a script `var` of the same name,
 *     `undefined` from instantiation, set to the block binding's current value when the declaration is evaluated.
 *
 * The var binding is a home in the dynamic carrier, numbered after the script's declarations and F1b's function values.
 * The checker binds a sloppy block function to its file, so one symbol stands for both bindings:
 * {@link namesBlockFunctionVar} splits a reference by position.
 *
 * (#7372 2a-3) Where the script already declares the name (a `var`, or a top-level function), the var binding is that
 * declaration's home: its dynamic script-var home, or F1b's function value home, which the evaluation's write makes
 * mutable (`preparedBindingRewritten` counts it, `annexBWritesScriptBinding`).
 *
 * Refused by name here: a function the dynamic closure route does not take (typed parameters), a var binding with a
 * built-in global's name (the global object already has the property, whose value a read before the block sees), a
 * name whose existing script binding has no dynamic home, duplicate declarations in strict code, and a checker-bound
 * read the var binding does not cover.
 */
import { ts } from "../../ts-api.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { irModuleGlobalBindingId } from "../abi-bindings.js";
import { annexBBlockFunctions, scopeBindsName, type AnnexBBlockFunction } from "../../shared/annexb-block-functions.js";
import type { ScriptVarTarget } from "./annexb-block-function-lowering.js";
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
 * references it `resolves`.
 */
export function blockVarProperties(
  checker: ts.TypeChecker,
  script: ts.SourceFile,
  observed: (name: string) => boolean,
) {
  const functions = scriptBlockFunctions([script]);
  const names = new Set([...varNames(functions)].filter(observed));
  return {
    names,
    owns: (node: ts.Node) =>
      ts.isFunctionDeclaration(node) &&
      functions.some((entry) => entry.declaration === node && names.has(node.name!.text)),
    resolves: (node: ts.Identifier) =>
      names.has(node.text) && namesBlockFunctionVar(functions, node, identifierValueSymbol(checker, node)),
  };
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
    if (entry.writesVar && (REALM_GLOBAL_NAMES.has(name) || libGlobals.has(name) || name === "undefined"))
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

/** The first ordinal of the new var bindings: after the script's declarations and F1b's function values. */
export function blockFunctionFirstOrdinal(
  sourceFile: ts.SourceFile,
  declarationValues: readonly ValueDeclaration[],
  model: ScriptVarModel,
): number {
  return moduleBindingDeclarationOrder(sourceFile, model).length + declarationValues.length;
}

/** The declarations that make a new var binding, the first of each of the {@link varNames}. */
function freshVars(functions: readonly AnnexBBlockFunction[]): readonly AnnexBBlockFunction["declaration"][] {
  const names = varNames(functions);
  return functions.flatMap(({ declaration }) => (names.delete(declaration.name.text) ? [declaration] : []));
}

/** The names some declaration writes and nothing else declares. */
const varNames = (functions: readonly AnnexBBlockFunction[]): Set<string> =>
  new Set(functions.filter((entry) => entry.writesVar && !entry.varExists).map((entry) => entry.declaration.name.text));

/** (#8143) Whether a declaration's var binding is a property of the global object, not a home. */
export type OwnsVarProperty = (declaration: ts.FunctionDeclaration) => boolean;

/**
 * The startup bindings of the new var bindings, numbered from `firstOrdinal`; (#8143) one that is a Script property has
 * no global.
 */
export function blockFunctionBindings(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  functions: readonly AnnexBBlockFunction[],
  firstOrdinal: number,
  ownsVar: OwnsVarProperty = () => false,
): IrModuleInitBindingIntent[] {
  const vars = freshVars(functions);
  return declarationValueBindings(sourceFile, sourceId, vars, firstOrdinal).map((binding, index) =>
    ownsVar(vars[index]!)
      ? Object.freeze({ ...binding, objectProperty: true as const, globalBindingId: null })
      : binding,
  );
}

/** The var bindings of a script's block functions: the globals of the new ones, and which one a node means. */
export interface BlockFunctionVars {
  readonly globals: readonly FunctionValueGlobal[];
  /** What the evaluation of `declaration` writes. */
  readonly writtenBy: (declaration: ts.FunctionDeclaration) => ScriptVarTarget | undefined;
  /**
   * The home of the var binding a reference to a block function's symbol means; undefined inside a declaring scope,
   * where the name is the block's. An unresolved reference outside both uses ordinary global lookup.
   */
  readonly resolve: (node: ts.Identifier, symbol: ts.Symbol | undefined) => FunctionValueGlobal | undefined;
}

function blockFunctionVars(
  functions: readonly AnnexBBlockFunction[],
  sourceId: IrSourceId,
  moduleInit: IrUnitId,
  firstOrdinal: number,
  existing: (name: string) => FunctionValueGlobal | undefined,
  ownsVar: OwnsVarProperty,
): BlockFunctionVars {
  const fresh = new Map(
    freshVars(functions).map((declaration, index) => {
      const name = declaration.name.text;
      const home = moduleInitDynamicHome(
        moduleInit,
        sourceId,
        irModuleGlobalBindingId(sourceId, firstOrdinal + index),
        name,
        { type: irDynamic(), mutable: true },
      );
      return [name, ownsVar(declaration) ? ("property" as const) : home];
    }),
  );
  const varOf = (name: string) => fresh.get(name) ?? existing(name);
  return {
    globals: [...fresh.values()].filter((home) => home !== "property"),
    writtenBy: (declaration) => {
      if (!functions.some((entry) => entry.declaration === declaration && entry.writesVar)) return undefined;
      const home = varOf(declaration.name!.text);
      return home === "property" ? home : home?.binding;
    },
    resolve: (node, symbol) => {
      if (!namesBlockFunctionVar(functions, node, symbol)) return undefined;
      const home = varOf(node.text);
      if (home === "property") return undefined;
      return home ?? (symbol ? refuse(node.text, "is read where no binding of it exists") : undefined);
    },
  };
}

/**
 * Whether a reference to a block function's name means the var binding: it lies in no scope that declares the function.
 * The compiler's checker binds a block function to its block: a reference outside every declaring scope has no symbol,
 * and is a reference to the global of its name.
 */
function namesBlockFunctionVar(
  functions: readonly AnnexBBlockFunction[],
  node: ts.Identifier,
  symbol: ts.Symbol | undefined,
): boolean {
  const own = functions.filter((entry) =>
    symbol
      ? symbol.declarations?.includes(entry.declaration)
      : entry.declaration.name.text === node.text && !boundInEnclosingFunction(node),
  );
  return own.length > 0 && !own.some(({ scope }) => node.pos >= scope.pos && node.end <= scope.end);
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
 * The var bindings of the program's block functions, when it has any (its only own source is a script), after refusing
 * the unmodelled ones. The caller owns the refusals' diagnostics (the script's module-init).
 */
export function scriptBlockFunctionVars(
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
): BlockFunctionVars | undefined {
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
  return blockFunctionVars(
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
