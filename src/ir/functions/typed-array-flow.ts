// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9091) Where the typed arrays a program allocates go: from `new Uint8Array(n)` into variables that keep their one
 * value, into parameters of functions all of whose calls are in sight, and out of such functions as their result.
 *
 * What reaches a common place belongs to one group, so that all places of a group hold a typed array of the same type
 * and nothing else. No use of a group is of a kind that memory has not, such as a loop over the elements; whether the
 * keys and values are right too is proven on the typed program (`dynamic/source-number-buffers.ts`). Purely syntactic,
 * on which binding a name reads: the checker's types come from here (`proven-types.ts`).
 */
import { isNonReferenceName, outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { identifierIndex } from "../../shared/callee-name-index.js";
import { forEachChild, ts } from "../../ts-api.js";
import { parameterIsWritten } from "../numeric/lattice-param-facts.js";
import { TYPED_ARRAY_CONSTRUCTORS } from "../program/builtin-prototype-keys.js";
import { type CallsInSight, type NamedFunction, passedArguments } from "./calls-in-sight.js";
import { returnedExpressions } from "./function-body-shape.js";

/** What holds a value: a variable, a parameter, or a function for its result. */
export type TypedArrayPlace = ts.VariableDeclaration | ts.ParameterDeclaration | NamedFunction;

export interface TypedArrayGroup {
  /** The name of the constructor of every array in it. */
  readonly type: string;
  readonly allocations: readonly TypedArrayAllocation[];
  readonly places: ReadonlySet<TypedArrayPlace>;
}

export type TypedArrayAllocation = ts.NewExpression & { readonly expression: ts.Identifier };

export interface TypedArrayFlow {
  readonly groups: readonly TypedArrayGroup[];
  /** The group of what the expression evaluates to, or of what the place holds. */
  readonly groupOf: (node: ts.Expression | TypedArrayPlace) => TypedArrayGroup | undefined;
  /** The expressions that evaluate to an array of the group. */
  readonly valuesOf: (group: TypedArrayGroup) => readonly ts.Expression[];
  /** The value goes to a place of its group, or nowhere. */
  readonly isPassedOn: (value: ts.Expression) => boolean;
}

export interface TypedArrayProgram {
  readonly sources: readonly ts.SourceFile[];
  /** Asked where the program allocates a typed array. */
  readonly calls: () => CallsInSight;
  readonly declarationOf: (name: ts.Identifier) => ts.Declaration | undefined;
  readonly isBuiltinConstructor: (name: ts.Identifier) => boolean;
  /** Every read of the variable finds what its initializer stored. */
  readonly keepsInitializer: (variable: ts.VariableDeclaration) => boolean;
}

const CONSTRUCTORS: ReadonlySet<string> = new Set(TYPED_ARRAY_CONSTRUCTORS);

/** The object of an element, of `length` or of `fill`. */
export function isReadAsMemory(value: ts.Expression): boolean {
  const { parent: member } = value;
  if (ts.isPropertyAccessExpression(member)) return member.name.text === "length" || member.name.text === "fill";
  return ts.isElementAccessExpression(member) && member.expression === value;
}

export function typedArrayFlow(program: TypedArrayProgram): TypedArrayFlow {
  const steps = flowSteps(program);
  const { isAllocation, originOf, receiverOf, storedInto, valuesHeldBy } = steps;
  const groups: TypedArrayGroup[] = [];
  const groupOfNode = new Map<ts.Node, TypedArrayGroup>();
  const seen = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (isAllocation(node) && !seen.has(node)) {
      const { allocations, group } = connectedWith(node, steps);
      allocations.forEach((allocation) => seen.add(allocation));
      if (group) {
        groups.push(group);
        [...allocations, ...group.places].forEach((member) => groupOfNode.set(member, group));
      }
    }
    forEachChild(node, visit);
  };
  program.sources.forEach((source) => visit(source));
  return {
    groups,
    groupOf: (node) => {
      const origin = groups.length > 0 && ts.isExpression(node) ? originOf(node) : node;
      return origin && groupOfNode.get(origin);
    },
    valuesOf: ({ allocations, places }) => [...allocations, ...[...places].flatMap(valuesHeldBy)],
    isPassedOn: (value) => receiverOf(value) !== undefined,
  };
}

/** All allocations connected with `start`, and their group if its places hold one type of array and nothing else. */
function connectedWith(
  start: TypedArrayAllocation,
  { isAllocation, originOf, receiverOf, storedInto, valuesHeldBy }: FlowSteps,
): { readonly allocations: readonly TypedArrayAllocation[]; readonly group?: TypedArrayGroup } {
  const type = start.expression.text;
  const reached = new Set<TypedArrayAllocation | TypedArrayPlace>([start]);
  let isGroup = true;
  for (const node of reached) {
    const isPlace = !ts.isNewExpression(node);
    for (const value of isPlace ? valuesHeldBy(node) : [node]) {
      const receiver = receiverOf(value);
      if (receiver) reached.add(receiver);
      // An element that anything else reads is a dynamic value, whatever the checker makes of the array's type.
      if (receiver === undefined && !isReadAsMemory(value)) isGroup = false;
    }
    if (!isPlace) {
      if (node.expression.text !== type) isGroup = false;
      continue;
    }
    const stored = isAnnotatedOtherwise(node, type) ? undefined : storedInto(node);
    const origins = stored?.map(originOf);
    if (!origins?.every((origin) => origin !== undefined)) isGroup = false;
    origins?.forEach((origin) => origin && reached.add(origin));
  }
  const allocations = [...reached].filter(isAllocation);
  if (!isGroup) return { allocations };
  const places = new Set([...reached].filter((node): node is TypedArrayPlace => !ts.isNewExpression(node)));
  return { allocations, group: { type, allocations, places } };
}

/** The source says that the place holds something else. */
const isAnnotatedOtherwise = ({ type }: TypedArrayPlace, allocator: string): boolean =>
  type !== undefined &&
  !(ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === allocator);

type FlowSteps = ReturnType<typeof flowSteps>;

/** The single steps of the flow: where a value comes from and goes to, and what a place takes and hands out. */
function flowSteps(program: TypedArrayProgram) {
  const { declarationOf, isBuiltinConstructor, keepsInitializer } = program;
  let callsOf: CallsInSight | undefined;
  const inSight = (): CallsInSight => (callsOf ??= program.calls());
  const readsOf = new Map<ts.Declaration, ts.Identifier[]>();
  const sortedNames = new Map<ts.SourceFile, Set<string>>();

  const isAllocation = (node: ts.Node): node is TypedArrayAllocation =>
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    CONSTRUCTORS.has(node.expression.text) &&
    isBuiltinConstructor(node.expression);

  const originOf = (value: ts.Expression): TypedArrayAllocation | TypedArrayPlace | undefined => {
    const node = skipOuterExpressions(value);
    if (isAllocation(node)) return node;
    if (ts.isCallExpression(node)) return calleeOf(node);
    const declaration = ts.isIdentifier(node) ? declarationOf(node) : undefined;
    return declaration && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))
      ? declaration
      : undefined;
  };
  const calleeOf = ({ expression, questionDotToken }: ts.CallExpression): NamedFunction | undefined => {
    const callee = ts.isIdentifier(expression) && !questionDotToken ? declarationOf(expression) : undefined;
    return callee && inSight().has(callee) ? (callee as NamedFunction) : undefined;
  };
  /** The place the value goes to; `null` where it is dropped, and `undefined` where something else is done with it. */
  const receiverOf = (value: ts.Expression): TypedArrayPlace | null | undefined => {
    const passed = outermostParenthesized(value);
    const user = passed.parent;
    if (ts.isExpressionStatement(user)) return null;
    if (ts.isVariableDeclaration(user)) return user;
    if (ts.isCallExpression(user)) return calleeOf(user)?.parameters[user.arguments.indexOf(passed)];
    const fn = ts.isReturnStatement(user) ? ts.findAncestor(user, ts.isFunctionLike) : undefined;
    return fn && inSight().has(fn) ? (fn as NamedFunction) : undefined;
  };
  /** Every value the place ever holds, if the sources show them all. */
  const storedInto = (place: TypedArrayPlace): readonly ts.Expression[] | undefined => {
    if (ts.isFunctionDeclaration(place)) {
      const isCalledDirectly = inSight()
        .get(place)!
        .every((call) => !call.arguments.some(ts.isSpreadElement));
      return isCalledDirectly ? returnedExpressions(place) : undefined;
    }
    if (!ts.isIdentifier(place.name)) return undefined;
    if (ts.isParameter(place)) return parameterIsWritten(place) ? undefined : passedArguments(place, inSight());
    return place.initializer && keepsInitializer(place) ? [place.initializer] : undefined;
  };
  const valuesHeldBy = (place: TypedArrayPlace): readonly ts.Expression[] => {
    if (ts.isFunctionDeclaration(place)) return inSight().get(place)!;
    return ts.isIdentifier(place.name) ? readsOfName(place.name, place) : [];
  };
  /** Every name in the file is resolved once: helpers call their parameters alike. */
  const readsOfName = (name: ts.Identifier, declaration: ts.Declaration): readonly ts.Identifier[] => {
    const file = name.getSourceFile();
    let sorted = sortedNames.get(file);
    if (!sorted) sortedNames.set(file, (sorted = new Set()));
    if (!sorted.has(name.text)) {
      sorted.add(name.text);
      for (const use of identifierIndex(file).get(name.text) ?? []) {
        const read = isNonReferenceName(use) ? undefined : declarationOf(use);
        if (!read || use.parent === read) continue;
        const reads = readsOf.get(read);
        if (reads) reads.push(use);
        else readsOf.set(read, [use]);
      }
    }
    return readsOf.get(declaration) ?? [];
  };
  return { isAllocation, originOf, receiverOf, storedInto, valuesHeldBy };
}
