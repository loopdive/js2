// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { parseDiagnosticsOf } from "../../checker/misread-syntax.js";
import { wrap } from "../library/library-text.js";
import { ts } from "../../ts-api.js";

export const FILE_PARAMETERS = "exports, require, module, __filename, __dirname";
// Parse the entire wrapper before inserting text into the guest program.
// Data writes, incomplete bodies and unsupported semantics confer no loader.
export function commonJsWrapper(text: string, parameters = FILE_PARAMETERS) {
  const body = text.replace(/^\uFEFF/, "").replace(/^#!.*/, "");
  const code = wrap(parameters, body);
  const wrapped = ts.createSourceFile("written.cjs", "const f = " + code, ts.ScriptTarget.Latest, true);
  const statement = wrapped.statements[0];
  if (
    !statement ||
    wrapped.statements.length !== 1 ||
    !ts.isVariableStatement(statement) ||
    parseDiagnosticsOf(wrapped).length
  )
    return;
  const bindings = statement.declarationList.declarations;
  const fn = bindings[0]?.initializer;
  if (bindings.length !== 1 || !fn || !ts.isFunctionExpression(fn) || fn.end !== wrapped.text.length) return;
  return { body, code };
}
