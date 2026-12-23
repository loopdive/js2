// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { hasAsyncModifier } from "./promise-delay.js";
import { ts } from "../../ts-api.js";
import { isAwaitUsingDeclarationList } from "../../shared/var-declaration-lists.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import { IrUnsupportedError } from "../outcomes.js";

/**
 * (#7857) Generator selector evidence. A lane with no IR lowering for a sync generator (#7850) sets it, so its
 * selector refuses the declaration instead of claiming it and failing at build. Generator methods are refused on every
 * lane until the class enabler lands (#7838).
 */
export interface IrGeneratorSelectionOptions {
  readonly refusesGeneratorFunctions?: true;
}

/**
 * Why the selector refuses a sync generator function, or undefined when it may claim it. (Async generators are
 * refused earlier, with the async functions.) A generator method needs the class enabler (#1370 Phase D, #7838); a
 * sync `function*` is refused where `refusesGeneratorFunctions` is set.
 */
export function generatorSelectionRefusal(
  isMethod: boolean,
  options: IrGeneratorSelectionOptions | undefined,
): "deferred-feature" | "generator-function" | undefined {
  if (isMethod) return "deferred-feature";
  return options?.refusesGeneratorFunctions ? "generator-function" : undefined;
}

/** (#7850) from-ast lowers a sync generator to `gen.start` / `gen.yield` for the generator producer only when set. */
export interface IrGeneratorLoweringOptions {
  readonly lowersGeneratorFunctions?: true;
}

/** The generator lowering option: (#7874) set by the Prepared lane that plans native generator frames, wasmgc standalone. */
export function generatorLoweringOption(nativeFrames: boolean): IrGeneratorLoweringOptions {
  return nativeFrames ? { lowersGeneratorFunctions: true } : {};
}

/**
 * (#7850) GeneratorStart runs no body statement: the body runs on the first `next`. (#8038) It hands out the home of
 * the generator's own function object (`ownFunctionObject`), as OrdinaryCreateFromConstructor links each generator
 * object to its `prototype`. A generator whose binding holds no fixed function object (a written binding, a
 * declaration in a module graph) refuses by name.
 */
export function generatorHome(ownFunctionObject: ModuleBindingGlobal | undefined, name: string): ModuleBindingGlobal {
  if (ownFunctionObject) return ownFunctionObject;
  throw new IrUnsupportedError(
    "type-resolution-unsupported",
    "build",
    `generator ${name}: its generator objects need its function object's prototype`,
  );
}

/**
 * (#8038) A sync `function*` declaration, (#8123) expression or (#8124) method, the generator shapes the Prepared path
 * admits as function values: its function object gets its own `prototype`, and its call a generator object.
 */
export const isSyncGeneratorFunction = (
  node: ts.Node,
): node is ts.FunctionDeclaration | ts.FunctionExpression | ts.MethodDeclaration =>
  (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node)) &&
  node.asteriskToken !== undefined &&
  !node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword);

/**
 * (#8124) A class generator method: a unit of its own that leads with its function object (`leadingFunctionObject`),
 * since a class evaluation makes a new one each time.
 */
export const isClassGeneratorMethod = (node: ts.Node): node is ts.MethodDeclaration =>
  ts.isMethodDeclaration(node) && ts.isClassLike(node.parent) && isSyncGeneratorFunction(node);

/** (#8038) A sync `function*` declaration: a top-level one is a unit of its own, with a module home. */
export const isSyncGeneratorDeclaration = (node: ts.Node): boolean =>
  ts.isFunctionDeclaration(node) && isSyncGeneratorFunction(node);

/**
 * (#8333) An async function that is no generator: a declaration, expression, arrow or method whose call answers a
 * promise, which the Prepared path admits as a function value over a coroutine (`generator-closures.ts`).
 */
export const isAsyncFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(node) && !(node as ts.FunctionLikeDeclaration).asteriskToken && hasAsyncModifier(node);

/**
 * (#8722) Whether `node` suspends the code that evaluates it: at an `await`, a `for await`, or the end of an
 * `await using`'s scope. Of a function that code evaluates only a computed name.
 */
export const suspendsAtAwait = (node: ts.Node): boolean =>
  ts.isAwaitExpression(node) ||
  (ts.isForOfStatement(node) && node.awaitModifier !== undefined) ||
  (ts.isVariableDeclarationList(node) && isAwaitUsingDeclarationList(node)) ||
  (ts.isFunctionLike(node)
    ? node.name !== undefined && ts.isComputedPropertyName(node.name) && suspendsAtAwait(node.name)
    : ts.forEachChild(node, (child) => suspendsAtAwait(child) || undefined) === true);
