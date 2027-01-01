// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Which object of a run stands for one of the analysis, and which code of the program made an object of the
// run. Only an object that exists once can be told itself: the code that makes it hands it over when it runs, and that
// it runs once is the first claim to check. Every other object is told by the code that made it, as its layout is.
import { HEIR } from "../../../src/ir/analysis/object-flow/functions.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { isArray, only } from "../../../src/ir/analysis/object-flow/known.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { onlyBuiltIn } from "../../../src/ir/analysis/object-flow/only-built-in.ts";
import { spelledName } from "../../../src/ir/analysis/object-flow/pattern-parts.ts";
import { isStaticElement } from "../../../src/shared/class-syntax.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Realm, Recorder, Where, Wrong } from "./probes.mts";

export interface Births {
  readonly recorders: readonly Recorder[];
  /**
   * The object of the run. Undefined where the run cannot tell it: it has not made the object, the place makes more
   * than this one, no expression gives what the place makes, or the run has no member of the language at its path.
   */
  of(object: AbstractObject): unknown;
  /**
   * The code that made an object of the run, as the origin of its object in the analysis names it: the function, the
   * member or the literal itself, and for what a `new` gives, the code of its constructor or, for an array, the `new`.
   * Undefined where the run did not see the object made: its constructor still runs, or it is of other code.
   */
  makerOf(value: object): ts.Node | undefined;
  /** The places that made more objects than the analysis has for them. */
  wrong(): readonly Wrong[];
}

/** The roles of an object that is what the code at its origin gives, as `ProgramFlow.objectAt` names them. */
const VALUE_ROLES: readonly string[] = ["function", "literal", HEIR, "created", "new"];
/** The role of the object that a function has as its `prototype` from the start. */
const PROTOTYPE = "prototype";
/** An array is what its literal gives, or its `new`: a call or a rest parameter gives others with it. */
const isMadeArray = (object: AbstractObject, at: ts.Node): boolean =>
  (isArray(object) || object.isTypedArray) && (ts.isArrayLiteralExpression(at) || ts.isNewExpression(at));

/** What a place has made: only the first of it is kept, so that a loop of the program does not fill the memory. */
interface Born {
  times: number;
  value?: unknown;
  /** What a function has as its `prototype` when it is made: a store can replace it later. */
  prototype?: unknown;
}

type Scope = ts.SourceFile | ts.Block | ts.ModuleBlock;
const isScope = (node: ts.Node): node is Scope => ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node);
const isDirective = (statement: ts.Statement): boolean =>
  ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
const isMade = (value: unknown): value is object =>
  typeof value === "function" || (typeof value === "object" && value !== null);

/** Where the run can read the function of a declaration: when its scope begins, which is when it is made. */
function whereDeclared(node: ts.FunctionDeclaration): Where | undefined {
  const { name, parent } = node;
  if (!name || !node.body || !isScope(parent)) return undefined;
  const sameName = parent.statements.filter((each) => ts.isFunctionDeclaration(each) && each.name?.text === name.text);
  const first = parent.statements.find((statement) => !isDirective(statement));
  return sameName.length === 1 && first ? { at: first, read: { name: name.text, when: "start" } } : undefined;
}

/** Where the run can see what the code at `node` makes; undefined for a member, which no expression gives. */
function whereMade(node: ts.Node, realm: Realm): Where | undefined {
  const real = realm.original(node);
  if (real && ts.isFunctionDeclaration(real)) return whereDeclared(real);
  if (real && ts.isClassDeclaration(real))
    return real.name && { at: real, read: { name: real.name.text, when: "end" } };
  return ts.isExpression(node) && realm.sees(node) ? { at: node } : undefined;
}

const ownPrototype = (value: unknown): unknown =>
  typeof value === "function" ? Object.getOwnPropertyDescriptor(value, PROTOTYPE)?.value : undefined;

/** The part of its property that a member of a class or of a literal puts its function in. */
const partOf = (member: ts.Node): "get" | "set" | "value" | undefined =>
  ts.isGetAccessor(member)
    ? "get"
    : ts.isSetAccessor(member)
      ? "set"
      : ts.isMethodDeclaration(member)
        ? "value"
        : undefined;

/**
 * The functions that a class or a literal makes with it, each with the member that spells it: no expression gives
 * them. Of two members with one name the property has the later, so the last is asked first, and a function keeps the
 * first code that it is found for.
 */
function membersMade(node: ts.Node, value: object): [fn: unknown, member: ts.Node][] {
  const made = (member: ts.ClassElement | ts.ObjectLiteralElementLike, holder: unknown): [unknown, ts.Node][] => {
    const part = partOf(member);
    const name = part && member.name && spelledName(member.name);
    const has = name !== undefined && isMade(holder) ? Object.getOwnPropertyDescriptor(holder, name) : undefined;
    return part && has ? [[has[part], member]] : [];
  };
  if (ts.isClassLike(node))
    return [...node.members]
      .reverse()
      .flatMap((member) => made(member, isStaticElement(member) ? value : ownPrototype(value)));
  return ts.isObjectLiteralExpression(node)
    ? [...node.properties].reverse().flatMap((member) => made(member, value))
    : [];
}

/** `constructions`: every `new` of the file that runs. */
export function birthsOf(known: KnownTypes, realm: Realm, constructions: readonly ts.NewExpression[]): Births {
  const { flow } = known;
  const roleOf = (object: AbstractObject): string | undefined =>
    [...VALUE_ROLES, PROTOTYPE].find((role) => flow.madeWith(object, role) === object);
  /** By the code that makes them and whether they are its value or its prototype: one object for each context. */
  const madeAt = new Map<ts.Node, { values: AbstractObject[]; prototypes: AbstractObject[] }>();
  for (const object of flow.objects()) {
    const { at } = object.origin;
    if (typeof at === "string" || !realm.runs(at)) continue;
    const role = roleOf(object) ?? (isMadeArray(object, at) ? "array" : undefined);
    if (!role) continue;
    if (!madeAt.has(at)) madeAt.set(at, { values: [], prototypes: [] });
    madeAt.get(at)![role === PROTOTYPE ? "prototypes" : "values"].push(object);
  }
  const born = new Map<ts.Node, Born>();
  /** The first code that is seen to give an object made it: a constructor can return what a literal has made. */
  const makers = new WeakMap<object, ts.Node>();
  const madeBy = (value: unknown, maker: ts.Node | undefined): void => {
    if (maker && isMade(value) && !makers.has(value)) makers.set(value, maker);
  };
  const made = [...madeAt.keys()].flatMap((node): Recorder[] => {
    const where = whereMade(node, realm);
    if (!where) return [];
    const here: Born = { times: 0 };
    born.set(node, here);
    const note = (value: unknown): void => {
      if (here.times++ === 0) Object.assign(here, { value, prototype: ownPrototype(value) });
      madeBy(value, node);
      if (isMade(value)) for (const [fn, member] of membersMade(node, value)) madeBy(fn, member);
    };
    return [{ ...where, note }];
  });
  // `new` takes its constructor from any expression that the text has.
  const constructed = constructions
    .filter((node) => realm.sees(node) && realm.original(node.expression) !== undefined)
    .map((node): Recorder => {
      const note = (value: unknown, constructor: unknown): void =>
        madeBy(value, isMade(constructor) ? makers.get(constructor) : undefined);
      return { at: node, first: node.expression, note };
    });

  return {
    // The recorder of an origin stands inside that of its `new`, and so notes first.
    recorders: [...constructed, ...made],
    of(object) {
      const path = object.isBuiltIn ? onlyBuiltIn(only(object)) : undefined;
      if (path !== undefined) return realm.builtIn(path);
      const { at } = object.origin;
      const alike = typeof at === "string" ? undefined : madeAt.get(at);
      const same = alike && [alike.values, alike.prototypes].find((objects) => objects.includes(object));
      const here = born.get(at as ts.Node);
      if (same?.length !== 1 || here?.times !== 1) return undefined;
      return same === alike!.prototypes ? here.prototype : here.value;
    },
    makerOf: (value) => makers.get(value),
    wrong() {
      return [...born].flatMap(([at, { times }]): Wrong[] => {
        const { values } = madeAt.get(at)!;
        const isOnce = values.every((object) => object.origin.isOnlyOne());
        if (!isOnce || times <= values.length) return [];
        return [{ at, what: `makes ${times} objects, and the analysis has ${values.length} that exist once` }];
      });
    },
  };
}
