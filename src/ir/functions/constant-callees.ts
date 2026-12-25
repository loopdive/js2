// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9360) The calls whose callee is one function whatever the program does: `f(…)`, where `f` is a function declared in
 * another function, or a `const` that holds a function literal, and nothing stores into `f`. Such a call names the
 * function's code, so it needs no dispatcher. The syntax of the binding is the whole proof, so the function may be used
 * as a value elsewhere, and it keeps the all-dynamic contract every other caller expects.
 */
import { hasDynamicScope, identifierValueSymbol } from "../../shared/binding-writes.js";
import { readsOwnCall } from "../../shared/body-references-own-this.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import type { VarScope } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { declaresVarNamed } from "../analysis/ast-scope.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import { hasSpreadArgument } from "./counted-arguments.js";
import { enclosingFunctionBody } from "./function-declaration-values.js";

export type ConstantFunction = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

const functions = new WeakMap<ts.Declaration, ConstantFunction | null>();

/** The function `call` calls, if its callee is constant and the function does not look at how it was called. */
export function constantCallee(call: ts.CallExpression, checker: ts.TypeChecker): ConstantFunction | undefined {
  const { expression } = call;
  if (!ts.isIdentifier(expression) || ts.isOptionalChain(call) || hasSpreadArgument(call)) return undefined;
  const declaration = identifierValueSymbol(checker, expression)?.valueDeclaration;
  if (!declaration) return undefined;
  let held = functions.get(declaration);
  if (held === undefined) functions.set(declaration, (held = heldFunction(declaration, checker) ?? null));
  return held ?? undefined;
}

/** The function the binding of `declaration` holds for as long as it can be read. */
function heldFunction(declaration: ts.Declaration, checker: ts.TypeChecker): ConstantFunction | undefined {
  const fn = declaredFunction(declaration);
  if (!fn || hasDynamicScope(declaration.getSourceFile()) || !ignoresItsCall(fn)) return undefined;
  const name = (declaration as ts.FunctionDeclaration | ts.VariableDeclaration).name as ts.Identifier;
  const declarations = identifierValueSymbol(checker, name)?.declarations;
  if (declarations?.length !== 1 || preparedBindingRewritten(checker, name)) return undefined;
  const owner = enclosingFunctionBody(declaration)!.parent as VarScope;
  return declaresVarNamed(owner, name.text) ? undefined : fn;
}

function declaredFunction(declaration: ts.Declaration): ConstantFunction | undefined {
  // The function of a block is a variable of its function as well, which holds nothing before the block runs.
  if (ts.isFunctionDeclaration(declaration))
    return declaration.name && declaration.body && declaration.parent === enclosingFunctionBody(declaration)
      ? declaration
      : undefined;
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return undefined;
  const { initializer, parent } = declaration;
  const holds = initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer));
  const isLocal = enclosingFunctionBody(declaration) !== undefined;
  return holds && isLocal && ts.isVariableDeclarationList(parent) && isConstantDeclarationList(parent)
    ? initializer
    : undefined;
}

/** It runs to its end in the call, and reads neither its receiver nor how many arguments it got. */
const ignoresItsCall = (fn: ConstantFunction): boolean =>
  !fn.asteriskToken &&
  !fn.modifiers?.length &&
  !fn.parameters.some(({ dotDotDotToken }) => dotDotDotToken) &&
  !readsOwnCall([...fn.parameters, fn.body!]);
