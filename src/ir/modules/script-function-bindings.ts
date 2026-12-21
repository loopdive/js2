// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8300) A Script's top-level function bindings as GlobalDeclarationInstantiation makes them (ES5 §10.5 steps 5 and
 * 8; §16.1.7 steps 8–10 and 16): one binding per name, initialized before any code runs with the function object of
 * the LAST function declaration of that name. An earlier declaration of the name never becomes a function object, and
 * a `var` of the name creates no binding: it only stores its initializer, if it has one, when its statement runs. The
 * checker models neither: it types a call of the name by the first declaration's signature, and gives each such
 * `var` declarator a symbol of its own. An ES module's duplicate is an early error, so only a Script's are read here.
 *
 * (#8232) A `var` shares the binding only where every module-init binding of its name is an untyped identifier `var`
 * of a top-level statement. A pattern, a loop head or a nested `var` keeps the ordinary ownership checks, which refuse
 * it (`irOwnedScriptVarHome`).
 */
import { isTopLevelStatementDeclaration } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { moduleBindingLexicalFlags, moduleInitBindings } from "./module-init-vars.js";

interface ScriptFunctionBinding {
  /** The bodied top-level declarations of the name, in source order. */
  readonly functions: readonly ts.FunctionDeclaration[];
  /** The `var` declarators of the name, or `undefined` where one of its bindings is no top-level identifier `var`. */
  readonly vars: readonly ts.VariableDeclaration[] | undefined;
}

const bindingsBySource = new WeakMap<ts.SourceFile, ReadonlyMap<string, ScriptFunctionBinding>>();

function scriptFunctionBindings(source: ts.SourceFile): ReadonlyMap<string, ScriptFunctionBinding> {
  const known = bindingsBySource.get(source);
  if (known) return known;
  const functions = new Map<string, ts.FunctionDeclaration[]>();
  if (!ts.isExternalModule(source) && !source.isDeclarationFile)
    for (const statement of source.statements)
      if (ts.isFunctionDeclaration(statement) && statement.name && statement.body)
        functions.set(statement.name.text, [...(functions.get(statement.name.text) ?? []), statement]);
  const vars = new Map<string, ts.VariableDeclaration[]>();
  const unshared = new Set<string>();
  for (const statement of source.statements)
    for (const bound of moduleInitBindings(statement, "with-for-in-of-heads")) {
      if (!("name" in bound) || !functions.has(bound.name.text)) continue;
      const { name, declaration } = bound;
      if (
        ts.isVariableDeclaration(declaration) &&
        !declaration.type &&
        !moduleBindingLexicalFlags(declaration) &&
        isTopLevelStatementDeclaration(declaration)
      )
        vars.set(name.text, [...(vars.get(name.text) ?? []), declaration]);
      else unshared.add(name.text);
    }
  const bindings = new Map(
    [...functions].map(([name, declarations]) => [
      name,
      { functions: declarations, vars: unshared.has(name) ? undefined : (vars.get(name) ?? []) },
    ]),
  );
  bindingsBySource.set(source, bindings);
  return bindings;
}

function bindingOf(declaration: ts.FunctionDeclaration): ScriptFunctionBinding | undefined {
  return declaration.name && scriptFunctionBindings(declaration.getSourceFile()).get(declaration.name.text);
}

/**
 * The declaration whose function object `declaration`'s binding holds: of a Script's top-level declarations of one
 * name the last, else `declaration` itself.
 */
export function liveFunctionDeclaration(declaration: ts.FunctionDeclaration): ts.FunctionDeclaration {
  const functions = bindingOf(declaration)?.functions;
  return functions?.includes(declaration) ? functions.at(-1)! : declaration;
}

/** Another top-level function declaration of the Script shares `declaration`'s binding. */
export function isRedeclaredScriptFunction(declaration: ts.FunctionDeclaration): boolean {
  const functions = bindingOf(declaration)?.functions;
  return functions !== undefined && functions.length > 1 && functions.includes(declaration);
}

/** `node` is a `var` declarator that names a Script function's binding: it declares no storage of its own. */
export function sharesFunctionBinding(node: ts.Node): node is ts.VariableDeclaration {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return false;
  return scriptFunctionBindings(node.getSourceFile()).get(node.name.text)?.vars?.includes(node) === true;
}

/** The `var` declarators that store an initializer into `declaration`'s binding. */
export function functionVarStores(declaration: ts.FunctionDeclaration): readonly ts.VariableDeclaration[] {
  return bindingOf(declaration)?.vars?.filter((variable) => variable.initializer !== undefined) ?? [];
}
