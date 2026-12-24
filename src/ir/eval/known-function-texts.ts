// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8907) The argument texts a `Function` site can be seen to run with where they are no constants: the site stands
 * in a function declaration, each argument is a string addition over constants and that function's parameters, and
 * calls of the function pass constant strings. `function make(t) { return Function("return " + t) }` with a
 * `make("1")` runs `return 1`.
 *
 * The answer is a list of candidates, not a proof that there are no others: the site compares its evaluated arguments
 * with each (`literal-dynamic-code-lowering.ts`), and any other text ends where dynamic code without a source does.
 */
import { ts } from "../../ts-api.js";
import { constantStringValue } from "../../shared/literal-string-value.js";

/** More candidates than this are a table of programs, which each would join the compiled one. */
const MAX_TEXTS = 16;

/** The candidate argument texts of `site`, distinct, in the source order of the calls that pass them. */
export function knownFunctionPieces(site: ts.CallExpression | ts.NewExpression): readonly (readonly string[])[] {
  const owner = ts.findAncestor(site, ts.isFunctionLike);
  const args = site.arguments;
  if (!args?.length || !owner || !ts.isFunctionDeclaration(owner) || !owner.name) return [];
  const found = new Map<string, readonly string[]>();
  for (const call of callsOf(owner.name.text, site.getSourceFile())) {
    const passed = new Map<string, string>();
    owner.parameters.forEach(({ name }, index) => {
      const argument = call.arguments[index];
      const text = argument && constantStringValue(argument);
      if (ts.isIdentifier(name) && text !== undefined) passed.set(name.text, text);
    });
    const pieces = args.map((argument) => constantStringValue(argument, ({ text }) => passed.get(text)));
    if (pieces.every((piece) => piece !== undefined)) found.set(JSON.stringify(pieces), pieces);
  }
  return found.size > MAX_TEXTS ? [] : [...found.values()];
}

/** The calls spelled `name(…)`: which binding the name has there decides only how good a candidate is. */
function callsOf(name: string, file: ts.SourceFile): readonly ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name)
      calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return calls;
}
