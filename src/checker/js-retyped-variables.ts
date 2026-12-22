// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8525) JavaScript variables that hold primitives of more than one type: `var x = 1; x = "one";`.
 *
 * The checker takes such a variable's type from its initializer and reports every other store as an error, which
 * rejects the program. The program states no such type. So a rejected file is checked once more, with the union of what
 * each such variable stores declared, where the checker then knows the one type the variable has at each read. A
 * program that is not rejected never comes here, and one that still is keeps its own errors.
 */
import { ts, forEachChild } from "../ts-api.js";
import type { TypedAST } from "./index.js";
import { checkerOracleOf, identifierWriteFact, type TypeFact, type TypeOracle } from "./oracle.js";
import { traceTs5Checker } from "./ts5-trace.js";
import { aliasedSymbol } from "../shared/aliased-symbol.js";
import {
  hasDynamicScope,
  type IdentifierWrite,
  identifierValueSymbol,
  identifierWritesOf,
  isLogicalAssignmentTarget,
  isNonReferenceName,
} from "../shared/binding-writes.js";
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceRunsDynamicCode,
} from "../shared/intrinsic-prototype-writes.js";

/** Not `bigint` and `symbol`: a slot of several types does not keep all they do (`x + 1n`, a description). */
const PRIMITIVES = ["number", "string", "boolean", "undefined", "null"] as const;
type Primitive = (typeof PRIMITIVES)[number];

/** What the variables of one file are declared to hold; nothing, once a read has no one type. */
type Declared = Map<ts.VariableDeclaration, ReadonlySet<Primitive>>;
const WITHDRAWN: ReadonlySet<Primitive> = new Set();
const MEMBER_WRITES = { memberWritesOnly: true } as const;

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

/** Whether `node` runs where the checker loses track of a store: in a `finally`, or inside a destructuring pattern. */
function runsUntracked(node: ts.Node): boolean {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent;
    if (ts.isFunctionLike(parent)) return false;
    if (ts.isTryStatement(parent) && parent.finallyBlock === child) return true;
    if (ts.isBindingElement(parent) && parent.initializer === child) return true;
    const isTarget = ts.isBinaryExpression(parent)
      ? parent.left === child && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      : (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === child;
    if (isTarget && (ts.isArrayLiteralExpression(child) || ts.isObjectLiteralExpression(child))) return true;
  }
  return false;
}

/** The variable `identifier` names, if its author gave it a value and no type. */
function inferredVariable(
  checker: ts.TypeChecker,
  declared: Declared,
  identifier: ts.Identifier,
): ts.VariableDeclaration | undefined {
  const variable = identifierValueSymbol(checker, identifier)?.valueDeclaration;
  if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer) return undefined;
  const hasType = variable.type !== undefined || ts.getJSDocType(variable) !== undefined;
  return hasType && !declared.has(variable) ? undefined : variable;
}

/** Whether `variable` is a property of the global object, which `file` may store by another way than its name. */
function isStoredAsProperty(file: ts.SourceFile, variable: ts.VariableDeclaration): boolean {
  const isGlobal = runnerOf(variable) === undefined && !(ts.getCombinedNodeFlags(variable) & ts.NodeFlags.BlockScoped);
  if (!isGlobal || !ts.isIdentifier(variable.name)) return false;
  return sourceMayWriteGlobalObject(file) || sourceMayWriteBindingUnseen(file, variable.name.text, MEMBER_WRITES);
}

/** The variables that `file` exports. */
function exportedVariables(file: ts.SourceFile, checker: ts.TypeChecker): ReadonlySet<ts.Node | undefined> {
  const module = checker.getSymbolAtLocation(file);
  const exported = module ? checker.getExportsOfModule(module) : [];
  return new Set(exported.map((symbol) => aliasedSymbol(checker, symbol)?.valueDeclaration));
}

/**
 * The variables of `file` that hold primitives of several types, more than are declared, with those types. The checker
 * does not see every store: not one that another function makes, nor one by way of the global object, and an importer
 * reads an exported variable at any time.
 */
function retypedVariables(file: ts.SourceFile, checker: ts.TypeChecker, declared: Declared): Declared {
  const oracle = checkerOracleOf(checker);
  const held = new Map<ts.VariableDeclaration, Set<Primitive> | undefined>();
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node)) {
      const variable = inferredVariable(checker, declared, write.target);
      if (!variable || declared.get(variable) === WITHDRAWN) continue;
      if (!held.has(variable)) {
        const initial = primitivesOf(oracle.typeFactOf(variable.name));
        held.set(variable, initial?.length ? new Set(initial) : undefined);
      }
      const isTracked = runnerOf(node) === runnerOf(variable) && !runsUntracked(node);
      const stored = isTracked ? storedPrimitives(oracle, write) : undefined;
      if (stored) stored.forEach((primitive) => held.get(variable)?.add(primitive));
      else held.set(variable, undefined);
    }
    forEachChild(node, visit);
  };
  visit(file);
  const exported = exportedVariables(file, checker);
  const retyped: Declared = new Map();
  for (const [variable, primitives] of held) {
    const isUnseen = exported.has(variable) || isStoredAsProperty(file, variable);
    const known = declared.get(variable)?.size ?? 1;
    if (primitives && primitives.size > known && !isUnseen) retyped.set(variable, primitives);
  }
  return retyped;
}

/**
 * Whether codegen reads the variable's slot at `node` without asking for its type: it iterates the value for a pattern
 * or an argument list, or takes it for a property's name.
 */
function readsSlot(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isComputedPropertyName(parent)) return true;
  if (ts.isSpreadElement(parent)) return ts.isCallExpression(parent.parent) || ts.isNewExpression(parent.parent);
  if (ts.isVariableDeclaration(parent)) return ts.isArrayBindingPattern(parent.name);
  return ts.isBinaryExpression(parent) && parent.right === node && ts.isArrayLiteralExpression(parent.left);
}

/** Whether the checker knows one type for the variable that `node` reads, which `writeBack` (`x += 1`) stores again. */
function readsOneType(oracle: TypeOracle, node: ts.Identifier, writeBack: IdentifierWrite | undefined): boolean {
  const read = primitivesOf(oracle.typeFactOf(node));
  // The checker takes the variable for what it was before a write-back.
  const stored = writeBack ? storedPrimitives(oracle, writeBack) : read;
  return read?.length === 1 && stored?.length === 1 && stored[0] === read[0];
}

/** The declared variables that `file` reads where the checker does not know the one type they have. */
function ambiguousVariables(file: ts.SourceFile, checker: ts.TypeChecker, declared: Declared): Declared {
  const oracle = checkerOracleOf(checker);
  const ambiguous: Declared = new Map();
  const writeBacks = new Map<ts.Identifier, IdentifierWrite>();
  const storedOnly = new Set<ts.Identifier>();
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node)) {
      const writesBack = write.kind === "numeric" || (write.kind === "value" && write.expr === node);
      if (writesBack) writeBacks.set(write.target, write);
      else if (!isLogicalAssignmentTarget(write.target)) storedOnly.add(write.target);
    }
    if (ts.isIdentifier(node) && !isNonReferenceName(node) && !storedOnly.has(node)) {
      const variable = inferredVariable(checker, declared, node);
      const isCertain = (): boolean =>
        readsOneType(oracle, node, writeBacks.get(node)) && !runsUntracked(node) && !readsSlot(node);
      if (variable && declared.get(variable)?.size && !isCertain()) ambiguous.set(variable, WITHDRAWN);
    }
    forEachChild(node, visit);
  };
  visit(file);
  return ambiguous;
}

/** Whether `node` is of a file parsed as JavaScript: an injected prelude has a JavaScript file parsed as TypeScript. */
function isParsedAsJs(node: ts.Node): boolean {
  return (node.flags & ts.NodeFlags.JavaScriptFile) !== 0;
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
  const isJs = isParsedAsJs(variable);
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

/** The program `program` is, with `file` in the place of its file of that name. */
function programWith(program: ts.Program, file: ts.SourceFile): ts.Program {
  const fileOf = (name: string) => (name === file.fileName ? file : program.getSourceFile(name));
  const library = program.getSourceFiles().find((source) => program.isSourceFileDefaultLibrary(source));
  return ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), {
    getSourceFile: fileOf,
    fileExists: (name) => fileOf(name) !== undefined,
    readFile: (name) => fileOf(name)?.text,
    getDefaultLibFileName: () => library?.fileName ?? "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => program.getCurrentDirectory(),
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  });
}

/** `ast`, or, if `isRejected` and it is not once the retyped variables of its JavaScript file are declared, that one. */
export function withRetypedVariables(ast: TypedAST, isRejected: (ast: TypedAST) => boolean): TypedAST {
  const { fileName, text, languageVersion } = ast.sourceFile;
  if (!isRejected(ast) || sourceRunsDynamicCode(ast.sourceFile) || hasDynamicScope(ast.sourceFile)) return ast;
  const kind = isParsedAsJs(ast.sourceFile) ? undefined : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, text, languageVersion, true, kind);
  const declared: Declared = new Map();
  for (;;) {
    const program = programWith(ast.program, file);
    const checker = program.getTypeChecker();
    const retyped = retypedVariables(file, checker, declared);
    const changed = retyped.size > 0 ? retyped : ambiguousVariables(file, checker, declared);
    if (changed.size === 0) {
      const syntacticDiagnostics = program.getSyntacticDiagnostics(file);
      const diagnostics = [...syntacticDiagnostics, ...program.getSemanticDiagnostics(file)];
      const result = {
        sourceFile: file,
        checker: traceTs5Checker(checker),
        program,
        diagnostics,
        syntacticDiagnostics,
      };
      return isRejected(result) ? ast : result;
    }
    for (const [variable, primitives] of changed) {
      declared.set(variable, primitives);
      declarePrimitives(variable, primitives);
    }
  }
}
