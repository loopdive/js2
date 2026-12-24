// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) The names of a Module that must be unique (§16.2.1.1): those it declares lexically, its functions and imports
 * among them, also against its `var`s, and those it exports. Unlike the rules of `detectEarlyErrors`, which every source
 * passes, what this reports of a module is an error for certain, so an `import()` of it can reject.
 */
import { ownExportedNames } from "../../ir/modules/module-export-resolution.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { collectVarDeclaredNames } from "./duplicates.js";
import { collectBindingNamesWithDuplicateCheck } from "./predicates.js";

/** What is wrong with the names of `module`, if anything is. */
export function repeatedModuleName(module: ts.SourceFile): string | undefined {
  const statements = module.statements.filter(isEvaluated);
  const [declared, repeated] = [new Set<string>(), new Set<string>()];
  for (const name of statements.flatMap(lexicalNames)) collectBindingNamesWithDuplicateCheck(name, declared, repeated);
  for (const name of collectVarDeclaredNames(statements)) if (declared.has(name)) repeated.add(name);
  const [redeclared] = repeated;
  if (redeclared !== undefined) return `Duplicate identifier '${redeclared}'`;
  const exported = statements.flatMap(ownExportedNames);
  const again = exported.find((name, index) => exported.indexOf(name) !== index);
  return again === undefined ? undefined : `Duplicate export name '${again}'`;
}

/** Not an overload's signature, or a TypeScript declaration that merges with others of its name. */
const isEvaluated = (statement: ts.Statement): boolean =>
  !(ts.isFunctionDeclaration(statement) && !statement.body) &&
  !ts.isEnumDeclaration(statement) &&
  !ts.isModuleDeclaration(statement);

/** The names among the LexicallyDeclaredNames of a module's `statement`. */
function lexicalNames(statement: ts.Statement): readonly ts.BindingName[] {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
    return statement.name ? [statement.name] : [];
  if (ts.isVariableStatement(statement))
    return isVarDeclarationList(statement.declarationList)
      ? []
      : statement.declarationList.declarations.map(({ name }) => name);
  if (!ts.isImportDeclaration(statement) || !statement.importClause) return [];
  const { name, namedBindings: bindings } = statement.importClause;
  const named = !bindings ? [] : ts.isNamespaceImport(bindings) ? [bindings] : bindings.elements;
  return [...(name ? [name] : []), ...named.map((binding) => binding.name)];
}
