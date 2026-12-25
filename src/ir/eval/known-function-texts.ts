// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8907) The argument texts a `Function` site can be seen to run with where they are no constants: the site stands
 * in a function declaration, each argument is a string addition over constants and that function's parameters, and
 * calls of the function pass constant strings. `function make(t) { return Function("return " + t) }` with a
 * `make("1")` runs `return 1`. (#9279) Or the site reads the variable of a loop over a list, itself or a property of it:
 * `rows.forEach((row) => Function("return " + row.text))`.
 *
 * The answer is a list of candidates, not a proof that there are no others: the site compares its evaluated arguments
 * with each (`literal-dynamic-code-lowering.ts`), and any other text ends where dynamic code without a source does.
 */
import { ts } from "../../ts-api.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { listedValues } from "./first-values.js";

/** More candidates than this are a table of programs, which each would join the compiled one. */
const MAX_TEXTS = 16;
/** The same for the elements of one list, which stand in the program anyway. */
const MAX_LISTED_TEXTS = 128;

type HeldText = (operand: ts.Expression) => string | undefined;

/** The candidate argument texts of `site`, distinct, in the source order of the calls or the elements that pass them. */
export function knownFunctionPieces(site: ts.CallExpression | ts.NewExpression): readonly (readonly string[])[] {
  const args = site.arguments;
  if (!args?.length) return [];
  const passed = textsPassedToOwner(site);
  return passed.length
    ? distinctPieces(args, passed, MAX_TEXTS)
    : distinctPieces(args, listedTexts(args), MAX_LISTED_TEXTS);
}

/** The texts of `args` under each of `candidates`, or none where they are more than `limit`. */
function distinctPieces(
  args: readonly ts.Expression[],
  candidates: readonly HeldText[],
  limit: number,
): readonly (readonly string[])[] {
  const found = new Map<string, readonly string[]>();
  for (const held of candidates) {
    const pieces = args.map((argument) => constantStringValue(argument, held));
    if (pieces.every((piece) => piece !== undefined)) found.set(JSON.stringify(pieces), pieces);
  }
  return found.size > limit ? [] : [...found.values()];
}

/** What the parameters of the function declaration around `site` hold in each call of it. */
function textsPassedToOwner(site: ts.Node): readonly HeldText[] {
  const owner = ts.findAncestor(site, ts.isFunctionLike);
  if (!owner || !ts.isFunctionDeclaration(owner) || !owner.name) return [];
  return callsOf(owner.name.text, site.getSourceFile()).map((call) => {
    const passed = new Map<string, string>();
    owner.parameters.forEach(({ name }, index) => {
      const argument = call.arguments[index];
      const text = argument && constantStringValue(argument);
      if (ts.isIdentifier(name) && text !== undefined) passed.set(name.text, text);
    });
    return (operand) => (ts.isIdentifier(operand) ? passed.get(operand.text) : undefined);
  });
}

/** What the variable of a loop that `args` read, or its properties, hold with each element of the list. */
function listedTexts(args: readonly ts.Expression[]): readonly HeldText[] {
  const variable = args.map(variableIn).find((name) => name && listedValues(name).length > 0);
  if (!variable) return [];
  const isVariable = (node: ts.Expression) => ts.isIdentifier(node) && node.text === variable.text;
  return listedValues(variable).map((element) => (operand) => {
    if (isVariable(operand)) return constantStringValue(element);
    if (!ts.isPropertyAccessExpression(operand) || !isVariable(operand.expression)) return undefined;
    return ts.isObjectLiteralExpression(element) ? propertyText(element, operand.name.text) : undefined;
  });
}

const variableIn = (node: ts.Node): ts.Identifier | undefined =>
  ts.isIdentifier(node) ? node : ts.forEachChild(node, variableIn);

function propertyText({ properties }: ts.ObjectLiteralExpression, key: string): string | undefined {
  const property = properties.find(({ name }) => name && ts.isIdentifier(name) && name.text === key);
  return property && ts.isPropertyAssignment(property) ? constantStringValue(property.initializer) : undefined;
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
