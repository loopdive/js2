// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9360) The calls whose callee is one function whatever the program does: `f(…)`, where `f` is a function declared in
 * another function, a named expression calling itself, or a `const` holding a function literal. An unwritten binding names the
 * function's code, so it needs no dispatcher. The syntax of the binding is the whole proof, so the function may be used
 * as a value elsewhere, and it keeps the all-dynamic contract every other caller expects.
 */
import { hasDynamicScope, identifierValueSymbol, skipOuterExpressions } from "../../shared/binding-writes.js";
import { readsOwnCall } from "../../shared/body-references-own-this.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { isUnwrittenFunction, unwrittenBindingOf } from "../analysis/ast-scope.js";
import type { IrFromAstResolver } from "../ast-lowering-plans.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import type { IrClosureSignature } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import type { IrUnitId } from "../identity.js";
import { hasSpreadArgument } from "./counted-arguments.js";
import { enclosingFunctionBody } from "./function-declaration-values.js";

type ConstantFunction = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

interface ConstantTarget {
  readonly target: IrFuncRef;
  readonly signature: IrClosureSignature;
}

/** Where the lowering of a call stands. */
interface CallHost<Asked extends keyof IrFromAstResolver> {
  readonly checker?: ts.TypeChecker;
  readonly resolver?: Pick<IrFromAstResolver, Asked>;
  readonly identityContext?: { readonly unitIdByDeclaration: ReadonlyMap<ts.Node, IrUnitId> };
}

/** What {@link constantFunction} answers for a declaration. */
const functions = new WeakMap<ts.Declaration, ConstantFunction | null>();

/** The code that `call` runs whatever the program does, if the function does not look at how it was called. */
export function constantTarget(
  call: ts.CallExpression,
  { checker, resolver, identityContext }: CallHost<"dynamicClosureSignature" | "callsConstant">,
): ConstantTarget | undefined {
  const { expression } = call;
  if (!checker || !ts.isIdentifier(expression) || ts.isOptionalChain(call) || hasSpreadArgument(call)) return undefined;
  const fn = constantFunction(expression, checker);
  const signature = fn && resolver?.dynamicClosureSignature?.(fn);
  const unitId = fn && identityContext?.unitIdByDeclaration.get(fn);
  if (!signature || !unitId) return undefined;
  resolver!.callsConstant?.(unitId);
  return { signature, target: irUnitFuncRef({ unitId, name: expression.text }) };
}

/**
 * (#10847) The code that `call` runs, where the flow of the program's closures shows it. Unlike a constant target, it can
 * lie in a function that is refused. An inner function of one with several bodies has other code in each of them, whose
 * captured variables can have other types.
 */
export function onlyCodeOf(
  call: ts.CallExpression,
  { resolver, identityContext }: CallHost<"onlyClosureOf" | "sealedBodiesOf">,
): IrFuncRef | undefined {
  const closure = resolver?.onlyClosureOf?.(call);
  const unitId = closure && identityContext?.unitIdByDeclaration.get(closure);
  if (!unitId || ts.findAncestor(closure, (node) => !!resolver?.sealedBodiesOf?.(node)?.apart.length)) return undefined;
  return irUnitFuncRef({ unitId, name: "closure" });
}

/** The function that the binding `name` names holds for as long as it can be read. */
function constantFunction(name: ts.Identifier, checker: ts.TypeChecker): ConstantFunction | undefined {
  const declarations = identifierValueSymbol(checker, name)?.declarations;
  if (declarations?.length !== 1) return undefined;
  const [declaration] = declarations as [ts.Declaration];
  // A named expression binds its own name inside the function, even at module scope (§15.2.5).
  const self = ts.isFunctionExpression(declaration);
  const body = self ? declaration.body : enclosingFunctionBody(declaration);
  if (self && enclosingFunctionBody(name) !== body) return undefined;
  // The checker can resolve a parameter default to a declaration in the body, outside its scope (§10.2.11).
  if (!body || name.pos < body.pos) return undefined;
  let held = functions.get(declaration);
  if (held === undefined) {
    const fn = heldFunction(declaration, body);
    functions.set(declaration, (held = fn && ignoresItsCall(fn) ? fn : null));
  }
  return held ?? undefined;
}

function heldFunction(declaration: ts.Declaration, body: ts.Node): ConstantFunction | undefined {
  if (ts.isFunctionExpression(declaration)) {
    const { name, parameters } = declaration;
    return name && !parameters.some(hasDynamicScope) && isUnwrittenFunction(name, body) ? declaration : undefined;
  }
  if (ts.isFunctionDeclaration(declaration)) {
    const { name, parent } = declaration;
    // The function of a block is a variable of its function as well, which holds nothing before the block runs.
    return name && declaration.body && parent === body && isUnwrittenFunction(name, body) ? declaration : undefined;
  }
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return undefined;
  const { initializer, name, parent } = declaration;
  const value = initializer && skipOuterExpressions(initializer);
  const isFunction = value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  const isConstant = ts.isVariableDeclarationList(parent) && isConstantDeclarationList(parent);
  return isFunction && isConstant && unwrittenBindingOf(name) === declaration ? value : undefined;
}

/**
 * It runs to its end in the call, and reads neither its receiver nor how many arguments it got. (#10942) `this` and
 * `arguments` in an arrow function are those of the code around it.
 */
export const ignoresItsCall = (fn: ConstantFunction): boolean =>
  !fn.asteriskToken &&
  !fn.modifiers?.length &&
  !fn.parameters.some(({ dotDotDotToken }) => dotDotDotToken) &&
  (ts.isArrowFunction(fn) || !readsOwnCall([...fn.parameters, fn.body!]));
