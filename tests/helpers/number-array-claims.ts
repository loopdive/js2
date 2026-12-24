// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Runs a program and compares its arrays with what `number-arrays.ts` states: an expression that is said to
// give such an array gives one, no other expression does, and the array holds numbers and nothing else.
import { compileFunction, createContext } from "node:vm";
import { analyzeMultiSource } from "../../src/checker/index.ts";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.ts";
import { numberArrays } from "../../src/ir/analysis/object-flow/number-arrays.ts";
import { ts } from "../../src/ts-api.ts";
import { insert, type Mark } from "./sealed-claims.ts";

export interface CheckedArrays {
  /** The code that makes them. */
  readonly makers: readonly string[];
  /** How many accesses the file has, and how many of them reach nothing but these arrays. */
  readonly accesses: readonly [typed: number, all: number];
  /** How many of the arrays the run made, and how often it met them. */
  readonly made: number;
  readonly met: number;
  readonly wrong: readonly string[];
  readonly thrown?: unknown;
}

/** `new (f(…)).C()` would call `f` with `new`. */
function isInConstructor(access: ts.Expression): boolean {
  const { parent } = access;
  if (ts.isAccessExpression(parent)) return isInConstructor(parent);
  return ts.isNewExpression(parent) && parent.expression === access;
}

/** The places where a value is used and the source can take a call around it. */
function isUsed(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isAccessExpression(parent)) return parent.expression === node && !isInConstructor(parent);
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) return parent.initializer === node;
  if (ts.isBinaryExpression(parent)) return parent.right === node && !ts.isObjectLiteralExpression(parent.left);
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.arguments?.includes(node) === true;
  return ts.isReturnStatement(parent);
}

/** `driver` runs after the program, as calls of its exports do. */
export function checkNumberArrays(source: string, driver = ""): CheckedArrays {
  const { entryFile, checker } = analyzeMultiSource({ "./source.js": source }, "./source.js", undefined, {
    allowJs: true,
  });
  const known = knownTypes(entryFile, checker, { isCompiled: true, isScript: true });
  const arrays = numberArrays(entryFile, known);
  const wrong = new Set<string>();
  const makers: string[] = [];
  const accesses: [number, number] = [0, 0];
  const nodes: { readonly node: ts.Expression; readonly isClaimed: boolean }[] = [];
  const marks: Mark[] = [];
  const mark = (node: ts.Expression, method: string): void => {
    marks.push({ from: node.getStart(), to: node.end, open: `__check.${method}(${nodes.length},(`, close: "))" });
    nodes.push({ node, isClaimed: arrays.areAll(known.expression(node)) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node)) {
      accesses[1]++;
      if (arrays.areAll(known.expression(node.expression))) accesses[0]++;
    }
    if (ts.isExpression(node) && !ts.isSpreadElement(node)) {
      if (arrays.isMadeAt(node)) {
        makers.push(node.getText());
        mark(node, "made");
      } else if (isUsed(node) && node.kind !== ts.SyntaxKind.SuperKeyword) mark(node, "used");
    }
    ts.forEachChild(node, visit);
  };
  visit(entryFile);

  const made = new Set<unknown>();
  let met = 0;
  const place = (node: ts.Node): string =>
    `${entryFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 60)}`;
  const runtime = {
    made(_index: number, value: unknown): unknown {
      made.add(value);
      return value;
    },
    used(index: number, value: unknown): unknown {
      const { node, isClaimed } = nodes[index]!;
      const isOne = made.has(value);
      if (isOne) met++;
      if (isClaimed !== isOne && !(value === null || value === undefined)) wrong.add(place(node));
      return value;
    },
  };
  const code = insert(source, marks).replace(/^export (default )?/gm, "");
  let thrown: unknown;
  try {
    const sandbox = createContext({ console: { log() {} } });
    compileFunction(`${code}\n;${driver}`, ["__check"], { parsingContext: sandbox })(runtime);
  } catch (error) {
    thrown = error;
  }
  for (const array of made)
    for (const key of Reflect.ownKeys(array as object))
      if (typeof (array as Record<PropertyKey, unknown>)[key] !== "number" && (array as [])[key as never] !== undefined)
        wrong.add(`${String(key)} holds ${typeof (array as [])[key as never]}`);
  return { makers, accesses, made: made.size, met, wrong: [...wrong], thrown };
}
