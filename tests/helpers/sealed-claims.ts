// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8948) Runs a program and compares every instance of a sealed constructor, at each access and each `new`, with what
// the facts for its struct state. A claim that does not hold would become a wrong result in compiled code.
// (#9083) The same for the prototype of each instance, what it inherits, and what a direct call runs, gets and gives.
// (#9117) Code that runs once for each call of a helper is compared with what the facts state for that call, too.
import { compileFunction, createContext } from "node:vm";
import { analyzeMultiSource } from "../../src/checker/index.ts";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.ts";
import type { FieldType } from "../../src/ir/analysis/object-flow/sealed-layouts.ts";
import type { CallContext, Context, TurnContext } from "../../src/ir/analysis/object-flow/contexts.ts";
import { INDEX, isIndexName, type Key } from "../../src/ir/analysis/object-flow/objects.ts";
import type { ClassCode, SealedCallable } from "../../src/ir/classes/sealed-callables.ts";
import type { SealedConstructor } from "../../src/ir/classes/sealed-constructors.ts";
import { partKey } from "../../src/ir/analysis/object-flow/pattern-parts.ts";
import { calleesOf } from "../../src/ir/classes/constructed-instances.ts";
import {
  type SealedAccess,
  type SealedConstruction,
  type SealedView,
  sealedFacts,
} from "../../src/ir/classes/sealed-facts.ts";
import type { SealedCall } from "../../src/ir/classes/sealed-invocations.ts";
import { isInside } from "../../src/ir/analysis/loop-shape.ts";
import { isSuperCall } from "../../src/ir/objects/super-syntax.ts";
import { classHeritage, isDerivedConstructor } from "../../src/shared/class-syntax.ts";
import { ts } from "../../src/ts-api.ts";

export interface CheckedStructs {
  /** The names of the constructors whose instances are structs. */
  readonly structs: readonly string[];
  /** How many of their instances the run made, and how many accesses these reached. */
  readonly objects: number;
  readonly accesses: number;
  /** How many keys its instances always find with one value on their prototypes, over all constructors. */
  readonly keptKeys: number;
  /** The calls that the facts give a function, as they stand in the source, and how often the run made one. */
  readonly direct: readonly string[];
  readonly calls: number;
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

/** (#9150) The code of a class too, where `this` is there from the start or after a leading `super(…)`. */
const isChecked = (node: ts.Node): node is ts.FunctionDeclaration | ts.FunctionExpression | ClassCode =>
  (ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ((ts.isMethodDeclaration(node) || ts.isAccessor(node)) && ts.isClassLike(node.parent)) ||
    (ts.isConstructorDeclaration(node) && (!isDerivedConstructor(node) || startsWithSuper(node)))) &&
  node.body !== undefined;

const startsWithSuper = ({ body }: ts.ConstructorDeclaration): boolean => {
  const [first] = body?.statements ?? [];
  return first !== undefined && ts.isExpressionStatement(first) && isSuperCall(first.expression);
};

const keyOf = (node: ts.AccessExpression): string =>
  ts.isPropertyAccessExpression(node) ? node.name.text : (node.argumentExpression as ts.StringLiteral).text;

/** A private name cannot be read from outside, so the access brings a function that reads it. */
type ReadPrivate = (value: unknown) => unknown;
const isPrivate = (key: string): boolean => key.startsWith("#");

/** `driver` runs after the program, as calls of its exports do. */
export function checkStructs(source: string, driver = ""): CheckedStructs {
  const { entryFile, checker } = analyzeMultiSource({ "./source.js": source }, "./source.js", undefined, {
    allowJs: true,
  });
  const known = knownTypes(entryFile, checker, { isCompiled: true });
  const facts = sealedFacts(known, () => false);
  const { contexts, functions } = known.flow;
  const isReached = (fn: ts.Node): boolean => contexts.each(fn, () => functions.isReached(fn)).some(Boolean);
  const constructorAt = (node: ts.Node, context: Context | undefined): SealedConstructor | undefined =>
    facts.constructors.find((each) => each.layout.declaration === node && each.context === context);
  const constructorOf = new Map(facts.constructors.map((each) => [each.layout, each]));
  const wrong = new Set<string>();
  const made = new Map<object, SealedConstructor>();
  /** (#9150) The classes that the run has defined. */
  const classes = new WeakMap<object, ts.Node>();
  /** Those whose constructor came to its end. */
  const isDone = new Set<object>();
  /** What each constructor keeps: its `prototype`, and values on it. Two can have one name. */
  const kept = new Map<SealedConstructor, Map<string, unknown>>();
  const nodes: ts.Node[] = [];
  const callables = [...facts.bodies.keys()];
  const callableAt = (node: ts.Node, context: Context | undefined): SealedCallable | undefined =>
    callables.find((each) => each.fn === node && each.context === context);
  /** What is stated for code that runs in the context: for all its runs, and for the body of its own. */
  const viewsAt = (node: ts.Node, context: Context | undefined): SealedView[] => {
    const own = context && [...facts.bodies].find(([each]) => each.context === context && isInside(node, each.fn));
    // A turn of a loop also belongs to the call around it.
    if (!own && context && "loop" in context) return viewsAt(node, context.outer);
    return own ? [facts, own[1]] : [facts];
  };
  const contextsOf = (code: ts.Node): Context[] =>
    contexts.each(code, () => contexts.current).filter((each): each is Context => each?.fn === code);
  const callsOf = (fn: ts.Node): CallContext[] =>
    contextsOf(fn).filter((each): each is CallContext => !("loop" in each));
  const turnsOf = (body: ts.Node): TurnContext[] =>
    contextsOf(body).filter((each): each is TurnContext => "loop" in each);
  /** The calls that have contexts and whose function has not started yet, the innermost last. */
  const starting: ts.Node[] = [];
  /** The context that the function was made in. */
  const madeIn = new WeakMap<object, Context>();
  /** What was before the dot when the access last ran. */
  const receivers = new Map<ts.Node, unknown>();
  /** The `new` expressions that run, the innermost last. */
  const running: ts.Node[] = [];
  let [met, called] = [0, 0];

  /** What the facts say of a `new` with each of its callees. */
  const sitesOf = (node: ts.Node): (SealedConstruction | undefined)[] =>
    calleesOf(node as ts.NewExpression).map((callee) => facts.constructions.get(callee));
  const place = (node: ts.Node): string =>
    `${entryFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 60)}`;
  const holds = ({ kind, nullable, ...type }: FieldType, value: unknown): boolean => {
    if (value === null) return nullable === "null" || nullable === "both";
    if (value === undefined) return nullable === "undefined" || nullable === "both";
    if (kind === "int32") return Object.is((value as number) | 0, value);
    // Its elements are the business of `array-claims.ts`.
    if (kind === "array") return Array.isArray(value) || ArrayBuffer.isView(value);
    const maker = made.get(value as object);
    if ("layouts" in type)
      // An object without a struct is not recorded.
      return type.layouts.some((layout) => !constructorOf.has(layout) || constructorOf.get(layout) === maker);
    const real: string = typeof value;
    return kind === "dynamic" || real === kind;
  };
  const checkFields = (object: object, { layout }: SealedConstructor, isWhole: boolean): void => {
    for (const key of Reflect.ownKeys(object))
      if (!layout.fields.some(({ name }) => name === key)) wrong.add(`${layout.name} has no field ${String(key)}`);
    for (const { name, type } of layout.fields)
      if (
        !isPrivate(name) &&
        (isWhole || Object.hasOwn(object, name)) &&
        !holds(type, (object as Record<string, unknown>)[name])
      )
        wrong.add(`${layout.name}.${name} is no ${JSON.stringify(type.kind)}`);
  };
  const keep = (maker: SealedConstructor, what: string, value: unknown): void => {
    if (!kept.has(maker)) kept.set(maker, new Map());
    const own = kept.get(maker)!;
    const before = own.get(what);
    // (#9454) What is not there yet can come later, where the facts say so.
    const isStored = before === undefined && maker.kept.get(what.slice("prototype.".length))?.types.has("undefined");
    if (own.has(what) && !isStored && !Object.is(before, value)) wrong.add(`${maker.layout.name}.${what} changes`);
    own.set(what, value);
  };
  /** Whether `value` is the function: the first check that its text holds is its own. */
  const isFunction = (value: unknown, { fn, context }: SealedCallable): boolean => {
    const index = typeof value === "function" && /__check\.entered\((\d+)/.exec(String(value))?.[1];
    return !!index && nodes[Number(index)] === fn && (!context || madeIn.get(value as object) === context);
  };
  const checkCall = (node: ts.CallExpression, call: SealedCall, method: unknown): void => {
    called++;
    const maker = call.access && made.get(receivers.get(call.access) as object);
    const target = call.targets.find((each) => !call.access || each.receivers.includes(maker!));
    const mayLack = call.lacksMethod === "until stored" || (call.lacksMethod === "on others" && !target);
    const isRight = method == null ? mayLack : target !== undefined && isFunction(method, target.callable);
    if (!isRight) wrong.add(`${place(node)}: another function`);
  };
  const valueAt = (value: unknown, key: string, read: ReadPrivate): unknown =>
    isPrivate(key) ? read(value) : (value as Record<string, unknown>)[key];
  /** The access is the callee of a direct call. */
  const checkCallee = (node: ts.Node, value: unknown, views: readonly SealedView[], read: ReadPrivate): void => {
    const { parent } = node;
    if (value == null || !ts.isCallExpression(parent) || parent.expression !== node) return;
    const key = keyOf(node as ts.AccessExpression);
    for (const { calls } of views) {
      const call = calls.get(parent);
      if (!call) continue;
      const isPlain = call.access ? call.access === node : call.args === parent.arguments;
      checkCall(parent, call, isPlain ? valueAt(value, key, read) : value);
    }
  };
  const checkInputs = ({ fn, self, parameters }: SealedCallable, given: unknown, passed: ArrayLike<unknown>): void => {
    if (self && !holds(self, given)) wrong.add(`${place(fn)}: another this`);
    parameters.forEach((type, at) => {
      if (!holds(type, passed[at])) wrong.add(`${place(fn)}: another argument ${at}`);
    });
  };
  const checkReceiver = (node: ts.Node, value: unknown, { accesses, choices }: SealedView, read: ReadPrivate): void => {
    for (const access of choices.get(node)?.values() ?? [accesses.get(node)]) checkAccess(node, value, access, read);
  };
  const checkAccess = (node: ts.Node, value: unknown, access: SealedAccess | undefined, read: ReadPrivate): void => {
    const maker = made.get(value as object);
    if (!maker) {
      const isExpected = value === null || value === undefined ? access?.mayBeNullish : access?.hasOtherReceivers;
      if (access && !isExpected) wrong.add(`${place(node)}: an unexpected receiver`);
      return;
    }
    if (!access?.receivers.includes(maker)) {
      wrong.add(`${place(node)}: ${maker.layout.name} is not expected there`);
      return;
    }
    const { key } = access;
    const field = maker.layout.fields.find(({ name }) => name === key);
    if (field && isStoreOnly(node)) return;
    const content = valueAt(value, key, read);
    if (field && !holds(field.type, content)) wrong.add(`${place(node)}: a field of another type`);
    if (!field && maker.kept.has(key)) keep(maker, `prototype.${key}`, content);
  };
  /** (#9495) The same for each part of a pattern that takes `value` apart. What a default gives is not at hand. */
  const checkParts = (pattern: ts.BindingName, value: unknown, views: readonly SealedView[]): void => {
    if (ts.isIdentifier(pattern) || value === undefined) return;
    if (ts.isArrayBindingPattern(pattern)) {
      for (const [index, part] of pattern.elements.entries())
        if (Array.isArray(value) && ts.isBindingElement(part)) checkParts(part.name, value[index], views);
      return;
    }
    if (made.has(value as object)) met += pattern.elements.length;
    for (const part of pattern.elements) {
      for (const view of views) checkReceiver(part, value, view);
      const key = partKey(part);
      if (key !== undefined && value !== null) checkParts(part.name, (value as Record<string, unknown>)[key], views);
    }
  };
  const runtime = {
    calling(index: number): void {
      starting.push(nodes[index]!);
    },
    /** The context in which the function runs that starts now and was made in `outer`. */
    here(index: number, outer?: Context): Context | undefined {
      const own = callsOf(nodes[index]!);
      const at = starting.findLastIndex((call) => own.some((each) => each.call === call));
      const [start] = at < 0 ? [] : starting.splice(at);
      return own.find((each) => each.call === start && each.outer === outer) ?? outer;
    },
    /** (#9878) The turn of a loop in which its variable is `name`. */
    turn(index: number, name: unknown, outer?: Context): Context | undefined {
      const isOf = (key: Key): boolean => (key === INDEX ? isIndexName(String(name)) : key === name);
      return turnsOf(nodes[index]!).find((each) => isOf(each.key) && each.outer === outer) ?? outer;
    },
    made(fn: object, context: Context | undefined): object {
      if (context) madeIn.set(fn, context);
      return fn;
    },
    defined(index: number, made: object): void {
      classes.set(made, nodes[index]!);
    },
    entered(index: number, self: object, target: unknown, passed: ArrayLike<unknown>, context?: Context): void {
      const node = nodes[index]!;
      // Where the analysis takes code for dead, every claim about what that code does can be wrong.
      if (ts.isFunctionLike(node) && !isReached(node)) wrong.add(`${place(node)}: runs`);
      if (facts.receivesObject(node) && Object(self) !== self) wrong.add(`${place(node)}: this`);
      // Behind `super(…)` it runs on the object of another class, and one that is made to be a prototype has no struct.
      const maker = constructorAt((target && classes.get(target)) ?? node, context);
      const isHeir = running.length > 0 && !sitesOf(running.at(-1)!).some(Boolean);
      if (target && maker && !isHeir && (classes.has(target) || !/^class\b/.test(String(target)))) {
        made.set(self, maker);
        if (maker.hasOnePrototype) keep(maker, "prototype", Object.getPrototypeOf(self));
      }
      const { parameters = [] } = node as Partial<ts.FunctionLikeDeclaration>; // a class has none
      parameters.forEach(({ name }, at) => checkParts(name, passed[at], viewsAt(node, context)));
      // The body for the context runs for no `new` that makes a prototype.
      for (const callable of new Set([callableAt(node, undefined), callableAt(node, isHeir ? undefined : context)]))
        if (callable) checkInputs(callable, self, passed);
    },
    receiver(index: number, value: unknown, context: Context | undefined, read: ReadPrivate): unknown {
      const node = nodes[index]!;
      const views = viewsAt(node, context);
      receivers.set(node, value);
      if (made.has(value as object)) met++;
      for (const view of views) checkReceiver(node, value, view, read);
      checkCallee(node, value, views, read);
      return value;
    },
    returned(index: number, value: unknown, context?: Context): unknown {
      const node = nodes[index] as ts.CallExpression;
      for (const { calls } of viewsAt(node, context)) {
        const results = calls.get(node)?.targets.map(({ callable }) => callable.result);
        const isOne = results?.some((type) => (type ? holds(type, value) : value === undefined));
        if (results && !isOne) wrong.add(`${place(node)}: gives something else`);
      }
      return value;
    },
    /** (#9433) What an object literal makes. */
    literal(index: number, value: object, context?: Context): object {
      for (const { literals } of viewsAt(nodes[index]!, context)) {
        const maker = literals.get(nodes[index]!);
        if (!maker) continue;
        made.set(value, maker);
        isDone.add(value);
        checkFields(value, maker, true);
        if (maker.hasOnePrototype) keep(maker, "prototype", Object.getPrototypeOf(value));
      }
      return value;
    },
    /** What a declaration takes apart. */
    apart(index: number, value: unknown, context?: Context): unknown {
      const { name } = nodes[index] as ts.VariableDeclaration;
      checkParts(name, value, viewsAt(nodes[index]!, context));
      return value;
    },
    /** (#10699) The same for the head of a `for-of`, of what each turn gives. */
    *apartInTurn(index: number, values: Iterable<unknown>, context?: Context): Generator {
      for (const value of values) yield this.apart(index, value, context);
    },
    constructing(index: number): void {
      running.push(nodes[index]!);
    },
    constructed(index: number, value: object): object {
      const node = nodes[index]!;
      // Those that threw are still there.
      while (running.pop() !== node);
      if (!sitesOf(node).some((site) => site?.maker === made.get(value)))
        wrong.add(`${place(node)}: makes something else`);
      const maker = made.get(value);
      if (maker) {
        isDone.add(value);
        checkFields(value, maker, true);
        for (const key of maker.kept.keys())
          if (!isPrivate(key)) keep(maker, `prototype.${key}`, (value as Record<string, unknown>)[key]);
      }
      return value;
    },
  };

  const marks: Mark[] = [];
  /** Names the context that the code at `node` runs in, where it has one. */
  const contextAt = (node: ts.Node): string => {
    // The variable of the context is one of the body, which code in a parameter does not see.
    const isIn = (code: ts.Node): boolean =>
      code !== node &&
      contextsOf(code).length > 0 &&
      isInside(node, (code as Partial<ts.FunctionLikeDeclaration>).body ?? code);
    const around = ts.findAncestor(node, isIn);
    return around ? `,${nameOf(around)}` : "";
  };
  /** The variable for the context of the function, or of the body of a loop. */
  const nameOf = (code: ts.Node): string => `__context${code.pos}`;
  const mark = (node: ts.Node, at: ts.Node, method: string, { first = "", last = "" } = {}): void => {
    let outer = at;
    while (ts.isAccessExpression(outer.parent) && outer.parent.expression === outer) outer = outer.parent;
    // `new f(…).C()` calls `f` with `new`; elsewhere a parenthesis could go on with the line above.
    const isInCallee = ts.isNewExpression(outer.parent) && outer.parent.expression === outer;
    const [before, after] = isInCallee ? ["(", ")"] : ["", ""];
    const open = `${before}__check.${method}(${nodes.length},(${first}`;
    marks.push({ from: at.getStart(), to: at.end, open, close: `)${contextAt(node) || ",undefined"}${last})${after}` });
    nodes.push(node);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer)
      mark(node, node.initializer, "apart");
    if (ts.isForOfStatement(node) && !node.awaitModifier && ts.isVariableDeclarationList(node.initializer)) {
      const [head] = node.initializer.declarations;
      if (ts.isObjectBindingPattern(head!.name)) mark(head!, node.expression, "apartInTurn");
    }
    if (ts.isAccessExpression(node)) {
      const last = ts.isPrivateIdentifier((node as ts.PropertyAccessExpression).name ?? node)
        ? `,(each)=>each.${keyOf(node)}`
        : "";
      if (node.expression.kind !== ts.SyntaxKind.SuperKeyword) mark(node, node.expression, "receiver", { last });
    } else if (ts.isNewExpression(node))
      mark(node, node, "constructed", { first: `__check.constructing(${nodes.length}),${callingAt(node)}` });
    else if (ts.isObjectLiteralExpression(node) && views.some(({ literals }) => literals.has(node)))
      mark(node, node, "literal");
    else if (
      ts.isCallExpression(node) &&
      !isSuperCall(node) &&
      (hasContext.has(node) || views.some(({ calls }) => calls.has(node)))
    )
      mark(node, node, "returned", { first: callingAt(node) });
    else if (isChecked(node)) {
      const directives = node.body!.statements.filter(
        (each) => ts.isExpressionStatement(each) && ts.isStringLiteral(each.expression),
      );
      const afterSuper = isDerivedConstructor(node) ? node.body!.statements[0]!.end : undefined;
      const at = afterSuper ?? directives.at(-1)?.end ?? node.body!.getStart() + 1;
      const start =
        contextsOf(node).length > 0 ? `const ${nameOf(node)}=__check.here(${nodes.length}${contextAt(node)});` : "";
      const open = `;__check.entered(${nodes.length},this,new.target,arguments${contextAt(node)});${start}`;
      marks.push({ from: at, to: at, open, close: "" });
      nodes.push(node);
      if (ts.isFunctionExpression(node) && contextAt(node))
        marks.push({ from: node.getStart(), to: node.end, open: "__check.made(", close: `${contextAt(node)})` });
    }
    if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && turnsOf(node.statement).length > 0) {
      const { statement } = node;
      const [{ variable }] = turnsOf(statement) as [TurnContext];
      const turn = `__check.turn(${nodes.length},${variable.name}${contextAt(node)})`;
      const open = `{const ${nameOf(statement)}=${turn};`;
      marks.push({ from: statement.getStart(), to: statement.end, open, close: "}" });
      nodes.push(statement);
    }
    if (ts.isClassLike(node)) {
      const at = node.members.pos;
      // The first field of an object: its other fields and a missing constructor work on it already.
      const first = `#__first=__check.entered(${nodes.length},this,Object.getPrototypeOf(this).constructor,[]${contextAt(node)});`;
      const open = `static{__check.defined(${nodes.length},this)}${classHeritage(node) ? "" : first}`;
      marks.push({ from: at, to: at, open, close: "" });
      nodes.push(node);
    }
    ts.forEachChild(node, visit);
  };
  const views = [facts, ...facts.bodies.values()];
  const hasContext = new Set<ts.Node>();
  const callingAt = (node: ts.Node): string => (hasContext.has(node) ? `__check.calling(${nodes.length}),` : "");
  const findContexts = (node: ts.Node): void => {
    if (isChecked(node)) for (const { call } of callsOf(node)) hasContext.add(call);
    ts.forEachChild(node, findContexts);
  };
  findContexts(entryFile);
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
  for (const [object, maker] of made) checkFields(object, maker, isDone.has(object));
  const keptKeys = facts.constructors.reduce((sum, maker) => sum + maker.kept.size, 0);
  const direct = [
    ...new Set(views.flatMap(({ calls }) => [...calls.keys()]).map(({ expression }) => expression.getText())),
  ].sort();
  const structs = facts.constructors.flatMap(({ isLiteral, layout: { name } }) => (isLiteral ? [] : [name]));
  structs.sort();
  return { structs, objects: made.size, accesses: met, keptKeys, direct, calls: called, wrong: [...wrong], thrown };
}
