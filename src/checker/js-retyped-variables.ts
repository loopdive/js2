// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8525) JavaScript variables that hold primitives of more than one type: `var x = 1; x = "one";`.
 *
 * The checker takes such a variable's type from its initializer and reports every other store as an error. The program
 * states no such type, so the union of what it stores is declared instead. The checker then narrows the variable to
 * the value it holds at each use, and still reports a value that flows where it does not fit.
 */
import { ts, forEachChild } from "../ts-api.js";
import { checkerOracleOf, identifierWriteFact, type TypeFact, type TypeOracle } from "./oracle.js";
import { type IdentifierWrite, identifierValueSymbol, identifierWritesOf } from "../shared/binding-writes.js";
import { JS_SOURCE_FILE_RE } from "../shared/js-source-file.js";

const PRIMITIVES = ["number", "string", "boolean", "bigint", "symbol", "undefined", "null"] as const;
type Primitive = (typeof PRIMITIVES)[number];

/** The primitives this module declared a variable to hold. A larger set replaces the declaration. */
const declaredPrimitives = new WeakMap<ts.VariableDeclaration, ReadonlySet<Primitive>>();

/** The primitive types of `fact`: none for a part the checker knows nothing about, `undefined` if it has an object. */
function primitivesOf(fact: TypeFact): Primitive[] | undefined {
  switch (fact.kind) {
    case "any":
    case "unknown":
    case "unresolvable":
      return [];
    case "void":
      return ["undefined"];
    case "union": {
      const parts = fact.parts.map(primitivesOf);
      if (parts.includes(undefined)) return undefined;
      const known = parts.flatMap((part) => part!);
      if (fact.nullable) known.push("null");
      if (fact.undefinable) known.push("undefined");
      return known;
    }
    default: {
      const primitive = PRIMITIVES.find((name) => name === fact.kind);
      return primitive && [primitive];
    }
  }
}

/** The primitive types `write` stores into a variable initialised with `initial`; `undefined` if it stores an object. */
function storedPrimitives(oracle: TypeOracle, write: IdentifierWrite, initial: TypeFact): Primitive[] | undefined {
  switch (write.kind) {
    case "numeric":
      return [initial.kind === "bigint" ? "bigint" : "number"];
    case "key":
      return ["string"];
    case "rest":
      return undefined;
    default:
      return primitivesOf(identifierWriteFact(oracle, write) ?? { kind: "unresolvable" });
  }
}

/** The variable `write` stores into, if `file` declares it with a value and its author wrote no type for it. */
function inferredVariable(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  write: IdentifierWrite,
): ts.VariableDeclaration | undefined {
  const variable = identifierValueSymbol(checker, write.target)?.valueDeclaration;
  if (!variable || !ts.isVariableDeclaration(variable) || variable.getSourceFile() !== file) return undefined;
  if (!variable.initializer) return undefined;
  const hasType = variable.type !== undefined || ts.getJSDocType(variable) !== undefined;
  return hasType && !declaredPrimitives.has(variable) ? undefined : variable;
}

/** The variables of `file` that hold primitives of several types, more than are declared, with those types. */
function retypedVariables(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
): ReadonlyMap<ts.VariableDeclaration, ReadonlySet<Primitive>> {
  const oracle = checkerOracleOf(checker);
  const held = new Map<ts.VariableDeclaration, Set<Primitive> | undefined>();
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node)) {
      const variable = inferredVariable(file, checker, write);
      if (!variable) continue;
      const initial = oracle.typeFactOf(variable.initializer!);
      if (!held.has(variable)) held.set(variable, asSet(primitivesOf(initial)));
      const stored = storedPrimitives(oracle, write, initial);
      if (stored) stored.forEach((primitive) => held.get(variable)?.add(primitive));
      else held.set(variable, undefined);
    }
    forEachChild(node, visit);
  };
  visit(file);
  const retyped = new Map<ts.VariableDeclaration, ReadonlySet<Primitive>>();
  for (const [variable, primitives] of held) {
    if (primitives && primitives.size > (declaredPrimitives.get(variable)?.size ?? 1))
      retyped.set(variable, primitives);
  }
  return retyped;
}

/** An initializer of no known type (`null` and `undefined` are `any` in JavaScript) states nothing to widen. */
function asSet(primitives: Primitive[] | undefined): Set<Primitive> | undefined {
  return primitives?.length ? new Set(primitives) : undefined;
}

/** Move `node`, parsed elsewhere, to the name of `variable`: TypeScript reports an error of the type there. */
function adoptNode<T extends ts.Node>(node: T, variable: ts.VariableDeclaration): T {
  const range = { pos: variable.name.getStart(), end: variable.name.end };
  const place = (moved: ts.Node): void => {
    ts.setTextRange(moved, range);
    ts.forEachChild(moved, place);
  };
  place(node);
  (node as { parent: ts.Node }).parent = variable;
  return node;
}

/** Type `variable` as `primitives`: by a JSDoc comment, or by an annotation where a prelude made the file TypeScript. */
function declarePrimitives(variable: ts.VariableDeclaration, primitives: ReadonlySet<Primitive>): void {
  declaredPrimitives.set(variable, primitives);
  const type = PRIMITIVES.filter((primitive) => primitives.has(primitive)).join(" | ");
  const isJs = (variable.flags & ts.NodeFlags.JavaScriptFile) !== 0;
  const donor = ts.createSourceFile(
    "type",
    isJs ? `var /** @type {${type}} */ x;` : `var x: ${type};`,
    ts.ScriptTarget.Latest,
    true,
    isJs ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  );
  const source = (donor.statements[0] as ts.VariableStatement).declarationList.declarations[0]!;
  const target = variable as { type?: ts.TypeNode; jsDoc?: ts.JSDoc[] };
  if (!isJs) {
    target.type = adoptNode(source.type!, variable);
    return;
  }
  const authored = (target.jsDoc ?? []).filter((comment) => !comment.tags?.some(ts.isJSDocTypeTag));
  const comments = ts.getJSDocCommentsAndTags(source).filter(ts.isJSDoc);
  target.jsDoc = [...authored, ...comments.map((comment) => adoptNode(comment, variable))];
}

/**
 * Declare what every retyped variable of the program's JavaScript files holds. A new program must check the files
 * returned, and may find more: a store that reads a retyped variable.
 */
function declareRetypedVariables(program: ts.Program): ts.SourceFile[] {
  const checker = program.getTypeChecker();
  const retyped = program
    .getSourceFiles()
    .filter((file) => JS_SOURCE_FILE_RE.test(file.fileName))
    .map((file) => ({ file, variables: retypedVariables(file, checker) }))
    .filter(({ variables }) => variables.size > 0);
  for (const { variables } of retyped) {
    variables.forEach((primitives, variable) => declarePrimitives(variable, primitives));
  }
  return retyped.map(({ file }) => file);
}

/** `program`, or what `recheck` makes of it, once every retyped variable is declared. */
export function withRetypedVariables(
  program: ts.Program,
  recheck: (retyped: readonly ts.SourceFile[]) => ts.Program,
): ts.Program {
  let current = program;
  for (;;) {
    const retyped = declareRetypedVariables(current);
    if (retyped.length === 0) return current;
    current = recheck(retyped);
  }
}

/** `ts.createProgram`, with the retyped variables of its JavaScript files declared. */
export function createProgramWithRetypedVariables(
  rootNames: readonly string[],
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
): ts.Program {
  const program = ts.createProgram(rootNames, options, host);
  return withRetypedVariables(program, () =>
    ts.createProgram(rootNames, options, {
      ...host,
      getSourceFile: (name, ...rest) => program.getSourceFile(name) ?? host.getSourceFile(name, ...rest),
    }),
  );
}
