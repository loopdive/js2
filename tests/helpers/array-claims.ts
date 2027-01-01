// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Runs a program and compares its arrays with what `proven-arrays.ts` states: an expression that is said to
// give such an array gives one, no other expression does, an array of numbers holds nothing else, and none is shorter
// than stated. (#9480) One that is said to be fixed has at the end what it had at first, and one of int32 has that and no
// hole.
import { compileFunction, createContext } from "node:vm";
import { analyzeMultiSource } from "../../src/checker/index.ts";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.ts";
import { type ArrayKind, isSameArrayKind } from "../../src/ir/analysis/object-flow/array-forms.ts";
import { provenArrays } from "../../src/ir/analysis/object-flow/proven-arrays.ts";
import { ts } from "../../src/ts-api.ts";
import { insert, type Mark } from "./sealed-claims.ts";

export interface CheckedArrays {
  /** The code that makes them, and which of it makes arrays of numbers. */
  readonly makers: readonly string[];
  readonly ofNumbers: readonly string[];
  readonly fixed: readonly string[];
  readonly ofInt32: readonly string[];
  /** (#10720) Those that make arrays which can change and have a vector of int32s. */
  readonly ofWords: readonly string[];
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
export function checkArrays(source: string, driver = ""): CheckedArrays {
  const { entryFile, checker } = analyzeMultiSource({ "./source.js": source }, "./source.js", undefined, {
    allowJs: true,
  });
  const known = knownTypes(entryFile, checker, { isCompiled: true, isScript: true });
  const arrays = provenArrays(known, () => false);
  const wrong = new Set<string>();
  const makers: string[] = [];
  const ofNumbers: string[] = [];
  const fixed: string[] = [];
  const ofInt32: string[] = [];
  const ofWords: string[] = [];
  const accesses: [number, number] = [0, 0];
  const nodes: {
    readonly node: ts.Expression;
    readonly kind: ArrayKind | undefined;
    readonly kinds: ArrayKind[];
    readonly leastLength: number;
  }[] = [];
  const marks: Mark[] = [];
  const mark = (node: ts.Expression, method: string): void => {
    marks.push({ from: node.getStart(), to: node.end, open: `__check.${method}(${nodes.length},(`, close: "))" });
    const value = known.expression(node);
    // Only a place that no access asks can hold arrays of several kinds.
    const kinds = [...value.types].flatMap((type) => arrays.kindOf({ types: new Set([type]) }) ?? []);
    const kind = arrays.kindOf(value);
    nodes.push({ node, kind, kinds, leastLength: kind ? arrays.leastLength(value) : 0 });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node)) {
      accesses[1]++;
      if (arrays.kindOf(known.expression(node.expression))) accesses[0]++;
    }
    if (ts.isExpression(node) && !ts.isSpreadElement(node)) {
      const kind = arrays.kindMadeAt(node);
      if (kind) {
        makers.push(node.getText());
        if (kind.elements !== "value") ofNumbers.push(node.getText());
        if (kind.elements === "int32") (kind.form === "fixed" ? ofInt32 : ofWords).push(node.getText());
        if (kind.form === "fixed") fixed.push(node.getText());
        mark(node, "made");
      } else if (isUsed(node) && node.kind !== ts.SyntaxKind.SuperKeyword) mark(node, "used");
    }
    ts.forEachChild(node, visit);
  };
  visit(entryFile);

  const made = new Map<unknown, ArrayKind | undefined>();
  const contents = new Map<unknown[], unknown[]>();
  let met = 0;
  const place = (node: ts.Node): string =>
    `${entryFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 60)}`;
  const runtime = {
    made(index: number, value: unknown): unknown {
      const { kind } = nodes[index]!;
      made.set(value, kind);
      if (kind?.form === "fixed") contents.set(value as unknown[], Array.prototype.slice.call(value));
      return value;
    },
    used(index: number, value: unknown): unknown {
      const { node, kind, kinds, leastLength } = nodes[index]!;
      if (made.has(value)) met++;
      if (value === null || value === undefined) return value;
      const own = made.get(value);
      const isReceiver = ts.isAccessExpression(node.parent);
      const said = kind || isReceiver ? [kind] : kinds;
      const isAsSaid = own ? said.some((each) => each && isSameArrayKind(each, own)) : !kind;
      if (!isAsSaid || (kind && (value as []).length < leastLength)) wrong.add(place(node));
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
  for (const [array, kind] of made)
    for (const key of Reflect.ownKeys(array as object))
      if (
        kind &&
        kind.elements !== "value" &&
        typeof (array as Record<PropertyKey, unknown>)[key] !== "number" &&
        (array as [])[key as never] !== undefined
      )
        wrong.add(`${String(key)} holds ${typeof (array as [])[key as never]}`);
  for (const [array, before] of contents) {
    const isInt32 = (value: unknown): boolean => Object.is((value as number) | 0, value);
    if (array.length !== before.length || !before.every((value, index) => Object.is(array[index], value)))
      wrong.add(`a fixed array changed: ${before}`);
    if (made.get(array)!.elements === "int32" && !before.every(isInt32)) wrong.add(`no int32: ${before}`);
  }
  return { makers, ofNumbers, fixed, ofInt32, ofWords, accesses, made: made.size, met, wrong: [...wrong], thrown };
}
