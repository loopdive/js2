// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { importedNames } from "../analysis/ast-scope.js";

/**
 * (#7113) Does the module declare `name` at top level — as a function only,
 * or (`functionsOnly` false) as any binding (function, class, variable,
 * import)? Syntactic: the module scope is what shadows a global.
 */
export function moduleDeclares(file: ts.SourceFile, name: string, functionsOnly: boolean): boolean {
  return file.statements.some((statement) => {
    if (ts.isFunctionDeclaration(statement)) return statement.name?.text === name;
    if (functionsOnly) return false;
    if (ts.isClassDeclaration(statement)) return statement.name?.text === name;
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name);
    }
    return importsName(statement, name);
  });
}

/** Whether `statement` is an import declaration that binds `name`. */
export const importsName = (statement: ts.Statement, name: string): boolean =>
  ts.isImportDeclaration(statement) && importedNames(statement).includes(name);
