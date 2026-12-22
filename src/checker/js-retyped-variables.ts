// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8525) JavaScript variables that hold primitives of more than one type: `var x = 1; x = "one";`.
 *
 * The checker takes such a variable's type from its initializer and reports every other store as an error. The program
 * states no such type, so the union of what it stores is declared instead, if the checker then knows the one type the
 * variable has at each read. Any other variable keeps its inferred type, and the error.
 */
import { ts, forEachChild } from "../ts-api.js";
import { checkerOracleOf, identifierWriteFact, type TypeFact, type TypeOracle } from "./oracle.js";
import { aliasedSymbol } from "../shared/aliased-symbol.js";
import {
  type IdentifierWrite,
  hasDynamicScope,
  identifierValueSymbol,
  identifierWritesOf,
  isNonReferenceName,
} from "../shared/binding-writes.js";
import { JS_SOURCE_FILE_RE } from "../shared/js-source-file.js";

/** Not `bigint` and `symbol`: a slot of several types does not keep all they do (`x + 1n`, a description). */
const PRIMITIVES = ["number", "string", "boolean", "undefined", "null"] as const;
type Primitive = (typeof PRIMITIVES)[number];

/** The primitives this module declared a variable to hold; none once a read has no one type. */
const declaredPrimitives = new WeakMap<ts.VariableDeclaration, ReadonlySet<Primitive>>();
const WITHDRAWN: ReadonlySet<Primitive> = new Set();

/** The primitive types of `fact`: none for a part the checker knows nothing about, `undefined` if it has any other. */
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

/** The primitive types `write` stores; `undefined` if it stores an object. */
function storedPrimitives(oracle: TypeOracle, write: IdentifierWrite): Primitive[] | undefined {
  switch (write.kind) {
    case "numeric":
      return ["number"];
    case "key":
      return ["string"];
    case "rest":
      return undefined;
    default:
      return primitivesOf(identifierWriteFact(oracle, write) ?? { kind: "unresolvable" });
  }
}

/** The function or class member whose run executes `node`; `undefined` for the module's. */
function runnerOf(node: ts.Node): ts.Node | undefined {
  return ts.findAncestor(
    node.parent,
    (parent) =>
      ts.isFunctionLike(parent) || ts.isPropertyDeclaration(parent) || ts.isClassStaticBlockDeclaration(parent),
  );
}

/** The variable `identifier` names, if a file of the program declares it with a value and its author wrote no type. */
function inferredVariable(checker: ts.TypeChecker, identifier: ts.Identifier): ts.VariableDeclaration | undefined {
  const variable = identifierValueSymbol(checker, identifier)?.valueDeclaration;
  if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer) return undefined;
  const hasType = variable.type !== undefined || ts.getJSDocType(variable) !== undefined;
  return hasType && !declaredPrimitives.has(variable) ? undefined : variable;
}

/** The variables that `file` exports. */
function exportedVariables(file: ts.SourceFile, checker: ts.TypeChecker): ReadonlySet<ts.Node | undefined> {
  const module = checker.getSymbolAtLocation(file);
  const exported = module ? checker.getExportsOfModule(module) : [];
  return new Set(exported.map((symbol) => aliasedSymbol(checker, symbol)?.valueDeclaration));
}

/**
 * The variables of `file` that hold primitives of several types, more than are declared, with those types. The checker
 * does not see a store that another function or an `eval` makes, and an importer reads an exported variable at any time.
 */
function retypedVariables(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
): ReadonlyMap<ts.VariableDeclaration, ReadonlySet<Primitive>> {
  const oracle = checkerOracleOf(checker);
  const held = new Map<ts.VariableDeclaration, Set<Primitive> | undefined>();
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node)) {
      const variable = inferredVariable(checker, write.target);
      if (!variable || declaredPrimitives.get(variable) === WITHDRAWN) continue;
      if (!held.has(variable)) {
        const initial = primitivesOf(oracle.typeFactOf(variable.initializer!));
        held.set(variable, initial?.length ? new Set(initial) : undefined);
      }
      const stored = runnerOf(write.target) === runnerOf(variable) && storedPrimitives(oracle, write);
      if (stored) stored.forEach((primitive) => held.get(variable)?.add(primitive));
      else held.set(variable, undefined);
    }
    forEachChild(node, visit);
  };
  visit(file);
  const exported = exportedVariables(file, checker);
  const retyped = new Map<ts.VariableDeclaration, ReadonlySet<Primitive>>();
  for (const [variable, primitives] of held) {
    if (!primitives || exported.has(variable)) continue;
    if (primitives.size > (declaredPrimitives.get(variable)?.size ?? 1)) retyped.set(variable, primitives);
  }
  return retyped;
}

/** Whether the checker knows one type for the variable that `node` reads, which `writeBack` (`x += 1`) stores again. */
function readsOneType(oracle: TypeOracle, node: ts.Identifier, writeBack: IdentifierWrite | undefined): boolean {
  const read = primitivesOf(oracle.typeFactOf(node));
  // The checker takes the variable for what it was before a write-back.
  const stored = writeBack ? storedPrimitives(oracle, writeBack) : read;
  return read?.length === 1 && stored?.length === 1 && stored[0] === read[0];
}

/** The declared variables that `file` reads where the checker does not know the one type they have. */
function ambiguousVariables(file: ts.SourceFile, checker: ts.TypeChecker): ReadonlySet<ts.VariableDeclaration> {
  const oracle = checkerOracleOf(checker);
  const ambiguous = new Set<ts.VariableDeclaration>();
  const writeBacks = new Map<ts.Identifier, IdentifierWrite>();
  const storedOnly = new Set<ts.Identifier>();
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node)) {
      const writesBack = write.kind === "numeric" || (write.kind === "value" && write.expr === node);
      if (writesBack) writeBacks.set(write.target, write);
      else storedOnly.add(write.target);
    }
    if (ts.isIdentifier(node) && !isNonReferenceName(node) && !storedOnly.has(node)) {
      const variable = inferredVariable(checker, node);
      const isDeclared = variable !== undefined && (declaredPrimitives.get(variable)?.size ?? 0) > 0;
      if (isDeclared && !readsOneType(oracle, node, writeBacks.get(node))) ambiguous.add(variable);
    }
    forEachChild(node, visit);
  };
  visit(file);
  return ambiguous;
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

/** The type `primitives`, parsed for a JavaScript file as a JSDoc comment and for a TypeScript one as an annotation. */
function parsedType(primitives: ReadonlySet<Primitive>, isJs: boolean): ts.VariableDeclaration {
  const type = PRIMITIVES.filter((primitive) => primitives.has(primitive)).join(" | ");
  const text = isJs ? `var /** @type {${type}} */ x;` : `var x: ${type};`;
  const kind = isJs ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const file = ts.createSourceFile("type", text, ts.ScriptTarget.Latest, true, kind);
  return (file.statements[0] as ts.VariableStatement).declarationList.declarations[0]!;
}

/** Declare that `variable` holds `primitives`, in place of an earlier declaration; `WITHDRAWN` leaves it without one. */
function declarePrimitives(variable: ts.VariableDeclaration, primitives: ReadonlySet<Primitive>): void {
  declaredPrimitives.set(variable, primitives);
  // A prelude makes a JavaScript file TypeScript.
  const isJs = (variable.flags & ts.NodeFlags.JavaScriptFile) !== 0;
  const source = primitives === WITHDRAWN ? undefined : parsedType(primitives, isJs);
  const target = variable as { type?: ts.TypeNode; jsDoc?: ts.JSDoc[] };
  if (!isJs) {
    target.type = source && adoptNode(source.type!, variable);
    return;
  }
  const authored = (target.jsDoc ?? []).filter((comment) => !comment.tags?.some(ts.isJSDocTypeTag));
  const declared = source ? ts.getJSDocCommentsAndTags(source).filter(ts.isJSDoc) : [];
  target.jsDoc = [...authored, ...declared.map((comment) => adoptNode(comment, variable))];
}

/**
 * Declare what the retyped variables of the program's JavaScript files hold, or, once no store adds a type, withdraw
 * the declarations that leave a read ambiguous. Returns the files changed, which a new program must check.
 */
function declareRetypedVariables(program: ts.Program): ReadonlySet<ts.SourceFile> {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((file) => JS_SOURCE_FILE_RE.test(file.fileName));
  const changed = new Set<ts.SourceFile>();
  const declare = (variable: ts.VariableDeclaration, primitives: ReadonlySet<Primitive>): void => {
    declarePrimitives(variable, primitives);
    changed.add(variable.getSourceFile());
  };
  for (const file of files.filter((candidate) => !hasDynamicScope(candidate))) {
    retypedVariables(file, checker).forEach((primitives, variable) => declare(variable, primitives));
  }
  if (changed.size > 0) return changed;
  for (const file of files) ambiguousVariables(file, checker).forEach((variable) => declare(variable, WITHDRAWN));
  return changed;
}

/** `program`, or what `recheck` makes of it, once every retyped variable is declared. */
export function withRetypedVariables(
  program: ts.Program,
  recheck: (changed: ReadonlySet<ts.SourceFile>) => ts.Program,
): ts.Program {
  let current = program;
  for (;;) {
    const changed = declareRetypedVariables(current);
    if (changed.size === 0) return current;
    current = recheck(changed);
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
