// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8907) The argument texts a `Function` site can be seen to run with where they are no constants, each argument a
 * string addition over constants and one of these:
 *
 * - parameters of the function declaration around the site, whose calls pass constant strings:
 *   `function make(t) { return Function("return " + t) }` with a `make("1")` runs `return 1`;
 * - (#9264) members that object literals of the file give constant strings: `Function("return " + row.source)` beside
 *   `[{ source: "Map" }, { source: "Set" }]` runs `return Map` and `return Set`;
 * - (#9279) the variable of a loop over a list of constant strings: `["1", "2"].forEach((t) => Function("return " + t))`.
 *
 * The answer is a list of candidates, not a proof that there are no others: the site compares its evaluated arguments
 * with each (`literal-dynamic-code-lowering.ts`), and any other text ends where dynamic code without a source does.
 */
import { ts } from "../../ts-api.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { listedValues } from "./first-values.js";

/** More candidates than this at one site are a table of programs, which each would join the compiled one. */
const MAX_TEXTS = 16;
/** (#9264) The table one file may have: its `Function` sites share it. */
const MAX_TEXTS_OF_FILE = 128;

/** The string that an expression holds in one run of the site; undefined where that run does not say. */
type KnownStrings = (expression: ts.Expression) => string | undefined;

/** The candidate argument texts of `site`, distinct, in the source order of the calls or object literals that say them. */
export function knownFunctionPieces(site: ts.CallExpression | ts.NewExpression): readonly (readonly string[])[] {
  const args = site.arguments;
  if (!args?.length) return [];
  const found = new Map<string, readonly string[]>();
  for (const known of [...passedByCalls(site), ...heldByObjects(args, site.getSourceFile()), ...takenFromList(args)]) {
    const pieces = args.map((argument) => constantStringValue(argument, known));
    if (pieces.every((piece) => piece !== undefined)) found.set(JSON.stringify(pieces), pieces);
  }
  if (found.size <= MAX_TEXTS) return [...found.values()];
  return found.size * nodesOf(site.getSourceFile(), isFunctionSite).length > MAX_TEXTS_OF_FILE
    ? []
    : [...found.values()];
}

const isFunctionSite = (node: ts.Node): node is ts.CallExpression | ts.NewExpression =>
  (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "Function";

/**
 * What each call spelled like one of the function declaration around `site` passes to its parameters. Which binding the
 * name has there decides only how good a candidate is.
 */
function passedByCalls(site: ts.Node): readonly KnownStrings[] {
  const owner = ts.findAncestor(site, ts.isFunctionLike);
  if (!owner || !ts.isFunctionDeclaration(owner) || !owner.name) return [];
  const { text } = owner.name;
  const isCall = (node: ts.Node): node is ts.CallExpression =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === text;
  return nodesOf(site.getSourceFile(), isCall).map((call) => {
    const passed = constantsByName(owner.parameters.map(({ name }, index) => [name, call.arguments[index]]));
    return (node) => (ts.isIdentifier(node) ? passed.get(node.text) : undefined);
  });
}

/** What each object literal of `file` holds, where `args` read a member by its name. */
function heldByObjects(args: readonly ts.Expression[], file: ts.SourceFile): readonly KnownStrings[] {
  if (!args.some((argument) => nodesOf(argument, ts.isPropertyAccessExpression).length > 0)) return [];
  return nodesOf(file, ts.isObjectLiteralExpression).map(({ properties }) => {
    const held = constantsByName(properties.filter(ts.isPropertyAssignment).map((p) => [p.name, p.initializer]));
    return (node) => (ts.isPropertyAccessExpression(node) ? held.get(node.name.text) : undefined);
  });
}

/** What the first variable of a loop that `args` read holds with each element of the list. */
function takenFromList(args: readonly ts.Expression[]): readonly KnownStrings[] {
  const variable = args.flatMap((argument) => nodesOf(argument, ts.isIdentifier)).find(isListed);
  if (!variable) return [];
  return listedValues(variable).map((element) => {
    const text = constantStringValue(element);
    return (node) => (ts.isIdentifier(node) && node.text === variable.text ? text : undefined);
  });
}

const isListed = (name: ts.Identifier): boolean => listedValues(name).length > 0;

function constantsByName(
  rows: readonly (readonly [ts.BindingName | ts.PropertyName, ts.Expression | undefined])[],
): ReadonlyMap<string, string> {
  const constants = new Map<string, string>();
  for (const [name, value] of rows) {
    const text = value && constantStringValue(value);
    if (ts.isIdentifier(name) && text !== undefined) constants.set(name.text, text);
  }
  return constants;
}
