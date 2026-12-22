// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8525) JavaScript variables that hold values of more than one type: `var x = 1; x = "one";`.
 *
 * The checker takes such a variable's type from its initializer and then reports every other store as an error. The
 * program states no such type. A JSDoc `any` says so to the checker, and every type that flows from the variable
 * follows: a function's result, an array's element, `typeof`.
 */
import { ts, forEachChild } from "../ts-api.js";
import { checkerOracleOf, identifierWriteTag, jsTagOfFact } from "./oracle.js";
import { JS_SOURCE_FILE_RE } from "../compiler/argument-diagnostics.js";
import { type IdentifierWrite, identifierValueSymbol, identifierWritesOf } from "../shared/binding-writes.js";

/** A value that a typed object slot can hold: every object, and `null`. */
function isObjectOrNull(type: ts.Type): boolean {
  const parts = type.isUnion() ? type.types : [type];
  return parts.every(
    (part) => (part.flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive | ts.TypeFlags.Null)) !== 0,
  );
}

/**
 * Whether `write` changes the kind of value the variable holds. Another object shape, or `null` in an object variable,
 * keeps the typed slot. A store that names no value (`[x] = []`, a loop head) has the verdict that widens the slot.
 */
function storeRetypes(checker: ts.TypeChecker, write: IdentifierWrite, variable: ts.VariableDeclaration): boolean {
  if (write.kind === "value") {
    const stored = checker.getTypeAtLocation(write.expr);
    const type = checker.getTypeAtLocation(variable);
    return !checker.isTypeAssignableTo(stored, type) && !(isObjectOrNull(stored) && isObjectOrNull(type));
  }
  const oracle = checkerOracleOf(checker);
  const tag = jsTagOfFact(oracle.typeFactOf(variable.name));
  return tag !== undefined && identifierWriteTag(oracle, write, tag, false) !== tag;
}

/** The variables of `file` that a store gives a value their inferred type excludes. A written type is the author's. */
function retypedVariables(file: ts.SourceFile, checker: ts.TypeChecker): ReadonlySet<ts.VariableDeclaration> {
  const retyped = new Set<ts.VariableDeclaration>();
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node)) {
      const variable = identifierValueSymbol(checker, write.target)?.valueDeclaration;
      if (!variable || !ts.isVariableDeclaration(variable) || variable.getSourceFile() !== file) continue;
      if (!variable.initializer || variable.type || ts.getJSDocType(variable) || retyped.has(variable)) continue;
      if (storeRetypes(checker, write, variable)) retyped.add(variable);
    }
    forEachChild(node, visit);
  };
  visit(file);
  return retyped;
}

/** The declaration of an `any` variable, parsed in the grammar of `kind`, whose nodes carry the type. */
function anyVariable(kind: ts.ScriptKind.JS | ts.ScriptKind.TS): ts.VariableDeclaration {
  const text = kind === ts.ScriptKind.JS ? "var /** @type {any} */ x;" : "var x: any;";
  const donor = ts.createSourceFile("any", text, ts.ScriptTarget.Latest, true, kind);
  return (donor.statements[0] as ts.VariableStatement).declarationList.declarations[0]!;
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

/** Type `variable` as `any`: by a JSDoc comment, or by an annotation where a prelude made the file TypeScript. */
function declareAny(variable: ts.VariableDeclaration): void {
  const target = variable as { -readonly [K in keyof ts.VariableDeclaration]: ts.VariableDeclaration[K] } & {
    jsDoc?: ts.JSDoc[];
    jsDocCache?: unknown;
  };
  if (!(variable.flags & ts.NodeFlags.JavaScriptFile)) {
    target.type = adoptNode(anyVariable(ts.ScriptKind.TS).type!, variable);
    return;
  }
  const comments = ts.getJSDocCommentsAndTags(anyVariable(ts.ScriptKind.JS)).filter(ts.isJSDoc);
  target.jsDoc = [...(target.jsDoc ?? []), ...comments.map((comment) => adoptNode(comment, variable))];
  target.jsDocCache = undefined;
}

/** Type every retyped variable of the program's JavaScript files as `any`. A new program must check the files returned. */
export function untypeRetypedVariables(program: ts.Program): ts.SourceFile[] {
  const checker = program.getTypeChecker();
  const retyped = program
    .getSourceFiles()
    .filter((file) => JS_SOURCE_FILE_RE.test(file.fileName))
    .map((file) => ({ file, variables: retypedVariables(file, checker) }))
    .filter(({ variables }) => variables.size > 0);
  for (const { variables } of retyped) variables.forEach(declareAny);
  return retyped.map(({ file }) => file);
}

/** `ts.createProgram`, with the retyped variables of its JavaScript files typed `any`. */
export function createProgramWithRetypedVariables(
  rootNames: readonly string[],
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
): ts.Program {
  const program = ts.createProgram(rootNames, options, host);
  if (untypeRetypedVariables(program).length === 0) return program;
  return ts.createProgram(rootNames, options, {
    ...host,
    getSourceFile: (name, ...rest) => program.getSourceFile(name) ?? host.getSourceFile(name, ...rest),
  });
}
