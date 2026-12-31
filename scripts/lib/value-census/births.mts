// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Which object of a run stands for one of the analysis. Only an object that exists once can be told: the code
// that makes it hands it to a probe when it runs, and that it runs once is the first claim to check.
import { HEIR } from "../../../src/ir/analysis/object-flow/functions.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { ts } from "../../../src/ts-api.ts";
import type { Probe, Realm } from "./probes.mts";

export interface Births {
  readonly probes: readonly Probe[];
  /** The object of the run; undefined where the run has not made it, or where its place makes more than this one. */
  of(object: AbstractObject): unknown;
  /** The places that made more objects than the analysis has for them. */
  wrong(): readonly string[];
}

/** The roles of an object that is what the code at its origin gives, as `ProgramFlow.objectAt` names them. */
const VALUE_ROLES: readonly string[] = ["function", "literal", HEIR, "created", "new"];
/** The role of the object that a function has as its `prototype` from the start. */
const PROTOTYPE = "prototype";

interface Birth {
  readonly value: unknown;
  /** What a function has as its `prototype` when it is made: a store can replace it later. */
  readonly prototype: unknown;
}

type Where = Pick<Probe, "at" | "read">;
type Scope = ts.SourceFile | ts.Block | ts.ModuleBlock;
const isScope = (node: ts.Node): node is Scope => ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node);
const isDirective = (statement: ts.Statement): boolean =>
  ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);

/** Where the run can read the function of a declaration: when its scope begins, which is when it is made. */
function whereDeclared(node: ts.FunctionDeclaration): Where | undefined {
  const { name, parent } = node;
  if (!name || !node.body || !isScope(parent)) return undefined;
  const sameName = parent.statements.filter((each) => ts.isFunctionDeclaration(each) && each.name?.text === name.text);
  const first = parent.statements.find((statement) => !isDirective(statement));
  return sameName.length === 1 && first ? { at: first, read: { name: name.text, isAfter: false } } : undefined;
}

/** Where the run can see what the code at `node` makes; undefined for a method, which no expression gives. */
function whereMade(node: ts.Node, realm: Realm): Where | undefined {
  const real = realm.original(node);
  if (real && ts.isFunctionDeclaration(real)) return whereDeclared(real);
  if (real && ts.isClassDeclaration(real))
    return real.name && { at: real, read: { name: real.name.text, isAfter: true } };
  return ts.isExpression(node) && realm.sees(node) ? { at: node } : undefined;
}

const ownPrototype = (value: unknown): unknown =>
  typeof value === "function" ? Object.getOwnPropertyDescriptor(value, PROTOTYPE)?.value : undefined;

export function birthsOf(known: KnownTypes, realm: Realm): Births {
  const { flow } = known;
  const roleOf = (object: AbstractObject): string | undefined =>
    [...VALUE_ROLES, PROTOTYPE].find((role) => flow.madeWith(object, role) === object);
  /** By the code that makes them and whether they are its value or its prototype: one object for each context. */
  const madeAt = new Map<ts.Node, { values: AbstractObject[]; prototypes: AbstractObject[] }>();
  for (const object of flow.objects()) {
    const { at } = object.origin;
    const role = roleOf(object);
    if (typeof at === "string" || !role || !realm.runs(at)) continue;
    if (!madeAt.has(at)) madeAt.set(at, { values: [], prototypes: [] });
    madeAt.get(at)![role === PROTOTYPE ? "prototypes" : "values"].push(object);
  }
  const born = new Map<ts.Node, Birth[]>();
  const probes = [...madeAt.keys()].flatMap((node): Probe[] => {
    const where = whereMade(node, realm);
    if (!where) return [];
    born.set(node, []);
    const see = (value: unknown): undefined => void born.get(node)!.push({ value, prototype: ownPrototype(value) });
    return [{ ...where, see }];
  });

  return {
    probes,
    of(object) {
      const { at } = object.origin;
      const made = typeof at === "string" ? undefined : madeAt.get(at);
      const [birth, ...others] = (made && born.get(at as ts.Node)) ?? [];
      const alike = made && [made.values, made.prototypes].find((objects) => objects.includes(object));
      if (alike?.length !== 1 || !birth || others.length > 0) return undefined;
      return alike === made!.prototypes ? birth.prototype : birth.value;
    },
    wrong() {
      return [...born].flatMap(([node, births]) => {
        const { values } = madeAt.get(node)!;
        const isOnce = values.every((object) => object.origin.isOnlyOne());
        if (!isOnce || births.length <= values.length) return [];
        return [
          `${realm.placeOf(node)}: makes ${births.length} objects, and the analysis has ${values.length} that exist once`,
        ];
      });
    },
  };
}
