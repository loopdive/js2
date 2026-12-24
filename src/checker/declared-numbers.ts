// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) Declares parameters the compiler proves to hold only numbers (`number-parameters.ts`), as if the source said
 * `: number`. A checker keeps the types it has answered, so the declared program gets a checker of its own.
 */
import { outermostParenthesized } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import type { TypeOracle } from "./oracle.js";

/**
 * `argument` is what a call passes for a parameter {@link withDeclaredNumbers} declared: the call applies ToNumber to
 * it, which the parameter cannot tell from the value itself. Such a parameter's type has no text.
 */
export function isPassedAsNumber(value: ts.Expression, oracle: TypeOracle): boolean {
  const argument = outermostParenthesized(value);
  const call = argument.parent;
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return false;
  const callee = oracle.aliasedValueDeclarationOf(call.expression);
  if (!callee || !ts.isFunctionDeclaration(callee)) return false;
  const type = callee.parameters[call.arguments.indexOf(argument)]?.type;
  return type !== undefined && type.pos === type.end;
}

/** `program` with `parameters`, of its own files, declared as numbers. The files are the same objects. */
export function withDeclaredNumbers(
  program: ts.Program,
  host: ts.CompilerHost,
  parameters: readonly ts.ParameterDeclaration[],
): ts.Program {
  if (parameters.length === 0) return program;
  for (const parameter of parameters) {
    const { end } = parameter.name;
    const type = ts.setTextRange(ts.factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword), { pos: end, end });
    (type as { parent: ts.Node }).parent = parameter;
    (parameter as { type?: ts.TypeNode }).type = type;
  }
  return ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), {
    ...host,
    getSourceFile: (name) => program.getSourceFile(name),
  });
}
