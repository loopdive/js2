// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) Runs a program and compares every object of a sealed constructor, at each access, call and return, with what
// the sealed layouts state. A claim that does not hold would become a wrong result without an error in compiled code.
import { compileFunction, createContext } from "node:vm";
import { analyzeMultiSource } from "../../src/checker/index.ts";
import { sealedLayoutsOf } from "../../src/ir/analysis/object-flow/sealed-objects.ts";
import {
  type SealedConstructorId,
  type SealedLayout,
  type SealedLayouts,
  sealedSite,
  type SealedValueType,
} from "../../src/ir/program/sealed-layouts.ts";
import type { IrSourceId, IrUnitId } from "../../src/shared/contracts/ir-identity.ts";
import { ts } from "../../src/ts-api.ts";

export interface CheckedProgram {
  readonly layouts: SealedLayouts;
  /** The verdict on each constructor, by the name of its function: "sealed" or the reason. */
  readonly verdicts: Readonly<Record<string, string>>;
  /** How many objects and accesses of sealed constructors the run met. */
  readonly objects: number;
  readonly accesses: number;
  readonly wrong: readonly string[];
  readonly thrown?: unknown;
}

interface Mark {
  readonly from: number;
  readonly to: number;
  readonly open: string;
  readonly close: string;
}

/** `source` with text around some of its nodes. What encloses another mark stays outside of it. */
function insert(source: string, marks: readonly Mark[]): string {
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

const nameOf = (fn: ts.Node): string => {
  const { parent } = fn;
  const name = (fn as ts.FunctionDeclaration).name ?? (ts.isVariableDeclaration(parent) ? parent.name : undefined);
  return name?.getText() ?? (ts.isBinaryExpression(parent) ? parent.left.getText() : `function at ${fn.getStart()}`);
};

const isStoreOnly = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node.parent) &&
  node.parent.left === node &&
  node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;

const kindOf = (value: unknown): string => (value === null ? "null" : typeof value);

const everyNode = (source: ts.SourceFile, visit: (node: ts.Node) => void): void => {
  const walk = (node: ts.Node): void => {
    visit(node);
    ts.forEachChild(node, walk);
  };
  walk(source);
};

const verdictsOf = ({ constructors }: SealedLayouts, names: ReadonlyMap<string, string>): Record<string, string> =>
  Object.fromEntries(
    [...constructors].map(([id, verdict]) => [names.get(id)!, verdict.kind === "sealed" ? "sealed" : verdict.reason]),
  );

/** The layouts of a program of several files, named as the compiler would name its functions. */
export function layoutsOf(files: Record<string, string>, entry = Object.keys(files)[0]!) {
  const { sourceFiles, entryFile, checker } = analyzeMultiSource(files, entry, undefined, { allowJs: true });
  const functions: ts.FunctionLikeDeclaration[] = [];
  const units = new Map<ts.Node, IrUnitId>();
  const classes = new Map<ts.Node, SealedConstructorId>();
  const sources = new Map(sourceFiles.map((source) => [source, source.fileName as IrSourceId]));
  for (const source of sourceFiles)
    everyNode(source, (node) => {
      if (ts.isClassLike(node)) classes.set(node, `${nameOf(node)}#${node.pos}` as SealedConstructorId);
      if (!ts.isFunctionLike(node) || !("body" in node) || !node.body) return;
      units.set(node, `${nameOf(node)}#${functions.length}` as IrUnitId);
      functions.push(node as ts.FunctionLikeDeclaration);
    });
  const layouts = sealedLayoutsOf(sourceFiles, checker, {
    sourceIdBySourceFile: sources,
    unitIdByDeclaration: units,
    classIdByDeclaration: classes as never,
  });
  const names = new Map([...units, ...classes].map(([node, id]) => [id as string, nameOf(node)]));
  return {
    layouts,
    verdicts: verdictsOf(layouts, names),
    entryFile,
    sourceId: sources.get(entryFile)!,
    functions,
    units,
  };
}

export function checkSealedLayouts(source: string, driver = ""): CheckedProgram {
  const { layouts, verdicts, entryFile, sourceId, functions, units } = layoutsOf({ "./source.js": source });
  const marks: Mark[] = [];
  const { accesses, constructions } = layouts.sources.get(sourceId) ?? {
    accesses: new Map(),
    constructions: new Map(),
  };
  const sealed = new Map(
    [...layouts.constructors].filter((each): each is [SealedConstructorId, SealedLayout] => each[1].kind === "sealed"),
  );

  const wrong = new Set<string>();
  const made = new Map<object, SealedConstructorId>();
  let met = 0;
  const nodes: ts.Node[] = [];
  const holds = (type: SealedValueType, value: unknown): boolean => {
    if (type.kind === "dynamic") return true;
    if (value === null || value === undefined) return kindOf(value) === type.absent;
    if (type.kind === "object") {
      const maker = made.get(value as object);
      return maker !== undefined && type.constructors.includes(maker);
    }
    if (type.kind === "i32") return typeof value === "number" && Object.is(value | 0, value);
    return kindOf(value) === (type.kind === "f64" ? "number" : type.kind);
  };
  const place = (node: ts.Node): string =>
    `${entryFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 60)}`;
  const expectType = (type: SealedValueType, value: unknown, what: string): void => {
    if (!holds(type, value))
      wrong.add(
        `${what} is ${JSON.stringify(type)}, but it holds ${kindOf(value)} ${typeof value === "number" ? value : ""}`,
      );
  };
  const checkFields = (object: object, id: SealedConstructorId, isWhole: boolean): void => {
    const { fields } = sealed.get(id)!;
    for (const key of Reflect.ownKeys(object))
      if (!fields.some((field) => field.key === key)) wrong.add(`${id} has no field ${String(key)}`);
    for (const { key, type, isInitialized } of fields) {
      if (Object.hasOwn(object, key)) expectType(type, (object as Record<string, unknown>)[key], `${id}.${key}`);
      else if (isWhole && isInitialized) wrong.add(`${id}.${key} is not there`);
    }
  };
  const runtime = {
    made(index: number, object: object, isNew: boolean): void {
      const id = units.get(functions[index]!)!;
      if (isNew && sealed.has(id)) made.set(object, id);
    },
    receiver(index: number, value: unknown): unknown {
      const node = nodes[index] as ts.PropertyAccessExpression | ts.ElementAccessExpression;
      const access = accesses.get(sealedSite(node.getStart(), node.end));
      const id = made.get(value as object);
      if (id !== undefined) {
        met++;
        if (!access?.receivers.includes(id)) wrong.add(`${place(node)}: ${id} is not expected there`);
        else {
          const field = sealed.get(id)!.fields.find(({ key }) => key === access.key);
          if (field && Object.hasOwn(value as object, access.key))
            expectType(field.type, (value as Record<string, unknown>)[access.key], `${id}.${access.key}`);
          else if (field && !isStoreOnly(node)) {
            if (field.isInitialized) wrong.add(`${place(node)}: ${access.key} is read before its first store`);
            expectType(
              field.type,
              (value as Record<string, unknown>)[access.key],
              `${id}.${access.key} before its store`,
            );
          }
          if (access.target === "field" && !field) wrong.add(`${place(node)}: ${access.key} is no field`);
        }
      } else if (access && !(value === null || value === undefined ? access.mayBeNullish : access.hasOtherReceivers))
        wrong.add(`${place(node)}: ${kindOf(value)} is not expected there`);
      return value;
    },
    constructed(index: number, value: object): object {
      const node = nodes[index]!;
      const claim = constructions.get(sealedSite(node.getStart(), node.end));
      if (claim && made.get(value) !== claim.constructor) wrong.add(`${place(node)}: makes something else`);
      if (made.has(value)) checkFields(value, made.get(value)!, true);
      return value;
    },
    entered(index: number, self: unknown, parameters: readonly unknown[]): void {
      const id = units.get(functions[index]!)!;
      const signature = layouts.signatures.get(id);
      if (!signature) return;
      if (signature.self) expectType(signature.self, self, `this of ${id}`);
      signature.parameters.forEach((type, at) => expectType(type, parameters[at], `parameter ${at} of ${id}`));
    },
    returned(index: number, value: unknown): unknown {
      const id = units.get(functions[index]!)!;
      const signature = layouts.signatures.get(id);
      if (signature) expectType(signature.result, value, `result of ${id}`);
      return value;
    },
  };

  everyNode(entryFile, (node) => {
    const mark = (at: ts.Node, method: string): void => {
      let outer = at;
      while (ts.isAccessExpression(outer.parent) && outer.parent.expression === outer) outer = outer.parent;
      // `new f(…).C()` calls `f` with `new`; elsewhere a parenthesis could go on with the line above.
      const isInCallee = ts.isNewExpression(outer.parent) && outer.parent.expression === outer;
      const [before, after] = isInCallee ? ["(", ")"] : ["", ""];
      marks.push({
        from: at.getStart(),
        to: at.end,
        open: `${before}__check.${method}(${nodes.length},(`,
        close: `))${after}`,
      });
      nodes.push(node);
    };
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (node.expression.kind !== ts.SyntaxKind.SuperKeyword) mark(node.expression, "receiver");
    } else if (ts.isNewExpression(node)) mark(node, "constructed");
    else if (ts.isReturnStatement(node) && node.expression) {
      const fn = ts.findAncestor(node, ts.isFunctionLike) as ts.FunctionLikeDeclaration;
      const { expression } = node;
      marks.push({
        from: expression.getStart(),
        to: expression.end,
        open: `(__check.returned(${functions.indexOf(fn)},(`,
        close: ")))",
      });
    }
  });
  functions.forEach((fn, index) => {
    if (!fn.body || !ts.isBlock(fn.body) || ts.isArrowFunction(fn)) return;
    const directives = fn.body.statements.filter(
      (each) => ts.isExpressionStatement(each) && ts.isStringLiteral(each.expression),
    );
    const at = directives.at(-1)?.end ?? fn.body.getStart() + 1;
    const isPlain = ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn);
    // `arguments` stays as it is: naming it makes no difference to the program.
    const entered = fn.parameters.every(({ name, dotDotDotToken }) => ts.isIdentifier(name) && !dotDotDotToken)
      ? `__check.entered(${index},this,[${fn.parameters.map(({ name }) => name.getText()).join()}]);`
      : "";
    const isDerived = ts.isConstructorDeclaration(fn);
    if (!isDerived)
      marks.push({
        from: at,
        to: at,
        open: `;${isPlain ? `__check.made(${index},this,new.target!==undefined);` : ""}${entered}`,
        close: "",
      });
  });
  const code = insert(source, marks).replace(/^ *export (?:default |\{.*)?/gm, "");
  let thrown: unknown;
  try {
    const body = `${ts.isExternalModule(entryFile) ? '"use strict";' : ""}${code}\n${driver}`;
    // In a realm of its own: some programs change the built-ins.
    compileFunction(body, ["__check"], { parsingContext: createContext({ performance, console }) })(runtime);
  } catch (error) {
    thrown = error;
  }
  for (const [object, id] of made) checkFields(object, id, thrown === undefined);
  return { layouts, verdicts, objects: made.size, accesses: met, wrong: [...wrong], thrown };
}
