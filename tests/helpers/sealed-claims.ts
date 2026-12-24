// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8948) Runs a program and compares every instance of a sealed constructor, at each access and each `new`, with what
// the facts for its struct state. A claim that does not hold would become a wrong result in compiled code.
import { compileFunction, createContext } from "node:vm";
import { analyzeMultiSource } from "../../src/checker/index.ts";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.ts";
import type { FieldType } from "../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { type SealedConstructor, sealedFacts } from "../../src/ir/classes/sealed-facts.ts";
import { ts } from "../../src/ts-api.ts";

export interface CheckedStructs {
  /** The names of the constructors whose instances are structs. */
  readonly structs: readonly string[];
  /** How many of their instances the run made, and how many accesses these reached. */
  readonly objects: number;
  readonly accesses: number;
  readonly wrong: readonly string[];
  readonly thrown?: unknown;
}

export interface Mark {
  readonly from: number;
  readonly to: number;
  readonly open: string;
  readonly close: string;
}

/** `source` with text around some of its nodes. What encloses another mark stays outside of it. */
export function insert(source: string, marks: readonly Mark[]): string {
  const points = marks.flatMap(({ from, to, open, close }, index) => [
    { at: from, isClose: false, length: from === to ? Number.POSITIVE_INFINITY : to - from, index, text: open },
    ...(from === to ? [] : [{ at: to, isClose: true, length: to - from, index, text: close }]),
  ]);
  points.sort(
    (a, b) =>
      a.at - b.at ||
      Number(b.isClose) - Number(a.isClose) ||
      (a.isClose ? a.length - b.length || b.index - a.index : b.length - a.length || a.index - b.index),
  );
  let [out, at] = ["", 0];
  for (const point of points) {
    out += source.slice(at, point.at) + point.text;
    at = point.at;
  }
  return out + source.slice(at);
}

const isStoreOnly = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node.parent) &&
  node.parent.left === node &&
  node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;

const isConstructor = (node: ts.Node): node is ts.FunctionDeclaration | ts.FunctionExpression =>
  (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.body !== undefined;

/** `driver` runs after the program, as calls of its exports do. */
export function checkStructs(source: string, driver = ""): CheckedStructs {
  const { entryFile, checker } = analyzeMultiSource({ "./source.js": source }, "./source.js", undefined, {
    allowJs: true,
  });
  const facts = sealedFacts(entryFile, knownTypes(entryFile, checker, { isCompiled: true }));
  const constructors = new Map(facts.constructors.map((each) => [each.layout.declaration, each]));
  const constructorOf = new Map(facts.constructors.map((each) => [each.layout, each]));
  const wrong = new Set<string>();
  const made = new Map<object, SealedConstructor>();
  /** What each constructor keeps: its `prototype`, and values on it. Two can have one name. */
  const kept = new Map<SealedConstructor, Map<string, unknown>>();
  const nodes: ts.Node[] = [];
  let met = 0;

  const place = (node: ts.Node): string =>
    `${entryFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 60)}`;
  const holds = ({ kind, nullable, ...type }: FieldType, value: unknown): boolean => {
    if (value === null) return nullable === "null" || nullable === "both";
    if (value === undefined) return nullable === "undefined" || nullable === "both";
    if (kind === "int32") return Object.is((value as number) | 0, value);
    // Its elements are the business of `number-array-claims.ts`.
    if (kind === "numbers") return Array.isArray(value);
    const maker = made.get(value as object);
    if ("layouts" in type)
      // An object without a struct is not recorded.
      return type.layouts.some((layout) => !constructorOf.has(layout) || constructorOf.get(layout) === maker);
    const real: string = typeof value;
    return kind === "dynamic" || real === kind;
  };
  const checkFields = (object: object, { layout }: SealedConstructor, isDone: boolean): void => {
    for (const key of Reflect.ownKeys(object))
      if (!layout.fields.some(({ name }) => name === key)) wrong.add(`${layout.name} has no field ${String(key)}`);
    for (const { name, type } of layout.fields)
      if ((isDone || Object.hasOwn(object, name)) && !holds(type, (object as Record<string, unknown>)[name]))
        wrong.add(`${layout.name}.${name} is no ${JSON.stringify(type.kind)}`);
  };
  const keep = (maker: SealedConstructor, what: string, value: unknown): void => {
    if (!kept.has(maker)) kept.set(maker, new Map());
    const own = kept.get(maker)!;
    if (own.has(what) && !Object.is(own.get(what), value)) wrong.add(`${maker.layout.name}.${what} changes`);
    own.set(what, value);
  };
  const runtime = {
    entered(index: number, self: object, target: object | undefined): void {
      const maker = constructors.get(nodes[index]!);
      if (facts.receivesObject(nodes[index]!) && Object(self) !== self) wrong.add(`${place(nodes[index]!)}: this`);
      // Behind `super(…)` it runs on the object of a class.
      if (!target || !maker || /^class\b/.test(String(target))) return;
      made.set(self, maker);
      if (maker.hasOnePrototype) keep(maker, "prototype", Object.getPrototypeOf(self));
    },
    receiver(index: number, value: unknown): unknown {
      const node = nodes[index]!;
      const access = facts.accesses.get(node);
      const maker = made.get(value as object);
      if (!maker) {
        const isExpected = value === null || value === undefined ? access?.mayBeNullish : access?.hasOtherReceivers;
        if (access && !isExpected) wrong.add(`${place(node)}: an unexpected receiver`);
        return value;
      }
      met++;
      if (!access?.receivers.includes(maker)) {
        wrong.add(`${place(node)}: ${maker.layout.name} is not expected there`);
        return value;
      }
      const { key } = access;
      const content = (value as Record<string, unknown>)[key];
      const field = maker.layout.fields.find(({ name }) => name === key);
      if (field && !isStoreOnly(node) && !holds(field.type, content))
        wrong.add(`${place(node)}: a field of another type`);
      if (!field && maker.keptKeys.has(key)) keep(maker, `prototype.${key}`, content);
      return value;
    },
    constructed(index: number, value: object): object {
      const node = nodes[index]!;
      if (made.get(value) !== facts.constructions.get(node)) wrong.add(`${place(node)}: makes something else`);
      const maker = made.get(value);
      if (maker) checkFields(value, maker, true);
      return value;
    },
  };

  const marks: Mark[] = [];
  const mark = (node: ts.Node, at: ts.Node, method: string): void => {
    let outer = at;
    while (ts.isAccessExpression(outer.parent) && outer.parent.expression === outer) outer = outer.parent;
    // `new f(…).C()` calls `f` with `new`; elsewhere a parenthesis could go on with the line above.
    const isInCallee = ts.isNewExpression(outer.parent) && outer.parent.expression === outer;
    const [before, after] = isInCallee ? ["(", ")"] : ["", ""];
    const open = `${before}__check.${method}(${nodes.length},(`;
    marks.push({ from: at.getStart(), to: at.end, open, close: `))${after}` });
    nodes.push(node);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isAccessExpression(node)) {
      if (node.expression.kind !== ts.SyntaxKind.SuperKeyword) mark(node, node.expression, "receiver");
    } else if (ts.isNewExpression(node)) mark(node, node, "constructed");
    else if (isConstructor(node)) {
      const directives = node.body!.statements.filter(
        (each) => ts.isExpressionStatement(each) && ts.isStringLiteral(each.expression),
      );
      const at = directives.at(-1)?.end ?? node.body!.getStart() + 1;
      const open = `;__check.entered(${nodes.length},this,new.target);`;
      marks.push({ from: at, to: at, open, close: "" });
      nodes.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(entryFile);
  const code = insert(source, marks).replace(/^ *export (?:default |\{.*)?/gm, "");
  let thrown: unknown;
  try {
    const body = `${ts.isExternalModule(entryFile) ? '"use strict";' : ""}${code}\n${driver}`;
    // In a realm of its own: some programs change the built-ins.
    compileFunction(body, ["__check"], { parsingContext: createContext({ performance, console }) })(runtime);
  } catch (error) {
    thrown = error;
  }
  for (const [object, maker] of made) checkFields(object, maker, thrown === undefined);
  const structs = facts.constructors.map(({ layout }) => layout.name).sort();
  return { structs, objects: made.size, accesses: met, wrong: [...wrong], thrown };
}
