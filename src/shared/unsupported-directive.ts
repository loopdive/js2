// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9063) A function declaration of generated source that stands for something the compiler does not provide says so in
 * a directive. The Prepared path refuses its body by that reason, so reaching it does what the build's policy for
 * unsupported code says. The function also throws, for an engine that takes the directive for the plain string it is.
 */
import { ts } from "../ts-api.js";

const DIRECTIVE = "js2 unsupported: ";

/** The body of a function declaration that stands for `what`. */
export const unsupportedBody = (what: string): string =>
  `{\n  ${JSON.stringify(DIRECTIVE + what)};\n  throw new Error(${JSON.stringify(what)});\n}`;

/** What the function with `body` stands for, if it says so. */
export function unsupportedReason(body: ts.ConciseBody | undefined): string | undefined {
  const first = body && ts.isBlock(body) ? body.statements[0] : undefined;
  if (!first || !ts.isExpressionStatement(first) || !ts.isStringLiteral(first.expression)) return undefined;
  const { text } = first.expression;
  return text.startsWith(DIRECTIVE) ? text.slice(DIRECTIVE.length) : undefined;
}
