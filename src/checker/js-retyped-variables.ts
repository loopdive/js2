// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8525) JavaScript variables that hold primitives of more than one type: `var x = 1; x = "one";`.
 *
 * The checker takes such a variable's type from its initializer and reports every other store as an error, which
 * rejects the program. The program states no such type. So for a rejected file the types each variable holds are
 * declared as a union, and the checker is asked which one the variable has at each read and store. A variable whose
 * type is certain everywhere is split into one per type (`x`, `x$string`), and a read goes to the one of its type. Codegen so meets ordinary variables of one type only. This module also decides where the
 * checker's answer is not certain, because it does not see a store or takes a path for impossible that is not.
 */
import { ts, forEachChild } from "../ts-api.js";
import type { TypedAST } from "./index.js";
import { checkerOracleOf, identifierWriteFact, type TypeFact, type TypeOracle } from "./oracle.js";
import {
  type AddedVariable,
  declarePrimitives,
  isParsedAsJs,
  type Primitive,
  PRIMITIVES,
  type Split,
  splitVariables,
  WITHDRAWN,
  withDefaultClauses,
} from "./js-variable-split.js";
import { programTypeChecker } from "./program-type-checker.js";
import { traceTs5Checker } from "./ts5-trace.js";
import { aliasedSymbol } from "../shared/aliased-symbol.js";
import {
  hasDynamicScope,
  type IdentifierWrite,
  identifierValueSymbol,
  identifierWritesOf,
  isLogicalAssignmentTarget,
  isNonReferenceName,
  skipOuterExpressions,
} from "../shared/binding-writes.js";
import {
  mayReadGlobalBindingWriter,
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceRunsDynamicCode,
} from "../shared/intrinsic-prototype-writes.js";
import { JS_SOURCE_FILE_RE } from "../shared/js-source-file.js";

/** What the variables of one file are declared to hold; nothing, once a name of theirs has no one type. */
type Declared = Map<ts.VariableDeclaration, ReadonlySet<Primitive>>;
const MEMBER_WRITES = { memberWritesOnly: true } as const;

/** The primitive types of `fact`: none if the checker does not know them all, `undefined` if it has any other. */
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
      if (parts.some((part) => part!.length === 0)) return [];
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
    if (ts.isFunctionLike(parent) && !runsInPlace(parent)) return false;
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

/** Whether `file` reads the member `name` of the global object, or one it does not spell. */
function readsGlobalMember(file: ts.SourceFile, name: string): boolean {
  const reads = (node: ts.Node): boolean | undefined => {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const object = skipOuterExpressions(node.expression);
      const isGlobal =
        object.kind === ts.SyntaxKind.ThisKeyword ||
        (ts.isIdentifier(object) && mayReadGlobalBindingWriter(object.text));
      const member = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
      const isSpelled = ts.isPropertyAccessExpression(node) || ts.isStringLiteralLike(member);
      if (isGlobal && (!isSpelled || (member as ts.Identifier | ts.StringLiteralLike).text === name)) return true;
    }
    return forEachChild(node, reads);
  };
  return reads(file) === true;
}

/** Whether `variable` is a property of the global object, which `file` may use by another way than its name. */
function isUsedAsProperty(file: ts.SourceFile, variable: ts.VariableDeclaration): boolean {
  const isGlobal = runnerOf(variable) === undefined && !(ts.getCombinedNodeFlags(variable) & ts.NodeFlags.BlockScoped);
  if (!isGlobal) return false;
  const name = (variable.name as ts.Identifier).text;
  const isWritten = sourceMayWriteGlobalObject(file) || sourceMayWriteBindingUnseen(file, name, MEMBER_WRITES);
  return isWritten || readsGlobalMember(file, name);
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
    const isUnseen = exported.has(variable) || isUsedAsProperty(file, variable);
    const known = declared.get(variable)?.size ?? 1;
    if (primitives && primitives.size > known && !isUnseen) retyped.set(variable, primitives);
  }
  return retyped;
}

/** Whether the assignment or update that is `write` reads its target first: `x += 1`, `x++`, `x ??= 1`. */
function readsTarget(write: IdentifierWrite): boolean {
  const { target } = write;
  const isWriteBack = write.kind === "value" && write.expr.pos <= target.pos && target.end <= write.expr.end;
  return write.kind === "numeric" || isWriteBack || isLogicalAssignmentTarget(target);
}

/** The one type the variable has at its name `node`, which `writes` store into; `undefined` if that is not certain. */
function typeAt(oracle: TypeOracle, node: ts.Identifier, writes: readonly IdentifierWrite[]): Primitive | undefined {
  // `{ x = 1 } = o` has no place for another name.
  if (ts.isShorthandPropertyAssignment(node.parent) && node.parent.objectAssignmentInitializer) return undefined;
  const types = writes.map((write) => storedPrimitives(oracle, write));
  if (writes.length === 0 || writes.some(readsTarget)) {
    types.push(runsUntracked(node) ? undefined : primitivesOf(oracle.typeFactOf(node)));
  }
  const [first] = types[0] ?? [];
  return types.every((type) => type?.length && type.every((part) => part === first)) ? first : undefined;
}

/** Where the last run of `store`, a node that stores into `variable`, has ended: a loop around it repeats it. */
function endOfStore(store: ts.Node, variable: ts.VariableDeclaration): number {
  const { parent: list } = variable;
  const isFresh = (loop: ts.Node): boolean =>
    (list.flags & ts.NodeFlags.BlockScoped) !== 0 && loop.pos <= variable.pos && variable.end <= loop.end;
  let { end } = store;
  for (let node = store.parent; node && !ts.isFunctionLike(node); node = node.parent) {
    // A loop with the variable in its body makes a new one each time.
    if (ts.isIterationStatement(node, false) && (node === list.parent || !isFresh(node))) end = node.end;
  }
  return end;
}

/** Whether `runner` runs once, where it stands: a called arrow function, which nothing can name to call it again. */
function runsInPlace(runner: ts.Node): boolean {
  if (!ts.isArrowFunction(runner) || ts.getCombinedModifierFlags(runner) & ts.ModifierFlags.Async) return false;
  let { parent } = runner;
  while (ts.isParenthesizedExpression(parent)) ({ parent } = parent);
  return ts.isCallExpression(parent) && skipOuterExpressions(parent.expression) === runner;
}

/** Where the function that reads `variable` at `node` starts, if it may run later than where it stands. */
function startOfReader(node: ts.Node, variable: ts.VariableDeclaration): number | undefined {
  const owner = runnerOf(variable);
  let reader: ts.Node | undefined;
  for (let runner = runnerOf(node); runner && runner !== owner; runner = runnerOf(runner)) {
    if (!runsInPlace(runner)) reader = runner;
  }
  return reader?.getStart();
}

/** The type `expr` has whatever its operands hold; `undefined` if the checker's word is all there is, as for `a[5]`. */
function provenPrimitive(expr: ts.Expression): Primitive | undefined {
  const value = skipOuterExpressions(expr);
  if (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value) || ts.isTypeOfExpression(value)) return "string";
  if (ts.isNumericLiteral(value)) return "number";
  if (ts.isPrefixUnaryExpression(value)) {
    if (value.operator === ts.SyntaxKind.ExclamationToken) return "boolean";
    // A BigInt has the other operators too, but no `+`.
    return value.operator === ts.SyntaxKind.PlusToken ? "number" : provenPrimitive(value.operand);
  }
  if (ts.isConditionalExpression(value)) {
    const type = provenPrimitive(value.whenTrue);
    return type === provenPrimitive(value.whenFalse) ? type : undefined;
  }
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return typeOfSum(provenPrimitive(value.left), provenPrimitive(value.right));
  }
  switch (value.kind) {
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
      return "boolean";
    case ts.SyntaxKind.NullKeyword:
      return "null";
    default:
      return undefined;
  }
}

/** The type of the sum of two operands of the proven types `left` and `right`. */
function typeOfSum(left: Primitive | undefined, right: Primitive | undefined): Primitive | undefined {
  if (left === "string" || right === "string") return "string";
  return left === "number" && right === "number" ? "number" : undefined;
}

/** Whether `write` stores a value that is proven to be of `type`, if the variable of that type holds only such. */
function isProvenStore(write: IdentifierWrite, type: Primitive): boolean {
  if (write.kind !== "value") return write.kind === "numeric" || write.kind === "key";
  const { expr } = write;
  const isSum = ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken;
  return (isSum ? typeOfSum(type, provenPrimitive(expr.right)) : provenPrimitive(expr)) === type;
}

/** The type at each name of a declared variable of `file`, by the name's end, and the variables it is uncertain for. */
function typesOfNames(file: ts.SourceFile, checker: ts.TypeChecker, declared: Declared) {
  const oracle = checkerOracleOf(checker);
  const types = new Map<number, Primitive>();
  const uncertain: Declared = new Map();
  const unproven = new Set<number>();
  const writes = new Map<ts.Identifier, IdentifierWrite[]>();
  const stores = new Map<ts.Identifier, ts.Node>();
  const addWrite = (write: IdentifierWrite) => writes.set(write.target, [...(writes.get(write.target) ?? []), write]);
  const lastStores = new Map<ts.VariableDeclaration, number>();
  const readers: [variable: ts.VariableDeclaration, start: number][] = [];
  const visit = (node: ts.Node): void => {
    for (const write of identifierWritesOf(node)) {
      addWrite(write);
      stores.set(write.target, node);
    }
    if (ts.isVariableDeclaration(node) && declared.has(node) && !writes.has(node.name as ts.Identifier)) {
      addWrite({ kind: "value", expr: node.initializer!, target: node.name as ts.Identifier });
    }
    if (ts.isIdentifier(node) && (writes.has(node) || !isNonReferenceName(node))) {
      const variable = inferredVariable(checker, declared, node);
      if (variable && declared.get(variable)?.size) {
        const type = typeAt(oracle, node, writes.get(node) ?? []);
        if (type) types.set(node.end, type);
        else uncertain.set(variable, WITHDRAWN);
        const reader = startOfReader(node, variable);
        if (reader !== undefined) readers.push([variable, reader]);
        if (type && writes.get(node)?.some((write) => !isProvenStore(write, type))) unproven.add(node.end);
        const store = stores.get(node);
        if (store) lastStores.set(variable, Math.max(lastStores.get(variable) ?? 0, endOfStore(store, variable)));
      }
    }
    forEachChild(node, visit);
  };
  visit(file);
  // Another function may run at any time after it is made, and again: it must not start before the last store.
  for (const [variable, start] of readers) {
    if (start < lastStores.get(variable)!) uncertain.set(variable, WITHDRAWN);
  }
  return { types, uncertain, unproven };
}

/** The split of the `declared` variables of `file`: the initializer's type keeps the name. */
function splitOf(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  declared: Declared,
  types: ReadonlyMap<number, Primitive>,
  unproven: ReadonlySet<number>,
): Split {
  const names = new Map<number, string>();
  const variables = new Map<number, Map<string, AddedVariable>>();
  const taken = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) taken.add(node.text);
    forEachChild(node, collect);
  };
  collect(file);
  const visit = (node: ts.Node): void => {
    const type = ts.isIdentifier(node) ? types.get(node.end) : undefined;
    if (type) {
      const identifier = node as ts.Identifier;
      const { end } = inferredVariable(checker, declared, identifier)!.name;
      if (type !== types.get(end)) {
        let name = `${identifier.text}$${type}`;
        while (taken.has(name)) name += "$";
        names.set(node.end, name);
        const added = variables.get(end) ?? new Map<string, AddedVariable>();
        const isProven = type !== "undefined" && !unproven.has(node.end) && added.get(name)?.isProven !== false;
        variables.set(end, added.set(name, { type, isProven }));
      }
    }
    forEachChild(node, visit);
  };
  visit(file);
  return { names, variables };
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

/**
 * The rejected `ast`, or, if `isAccepted`, what it is with the retyped variables of its JavaScript file split. Two
 * splits must be accepted. The one with every type declared shows the errors that `any` hides at another store. The
 * one that is compiled declares only proven types, because codegen trusts a declared one.
 */
export function withSplitVariables(ast: TypedAST, isAccepted: (ast: TypedAST) => boolean): TypedAST {
  const { fileName, text, languageVersion } = ast.sourceFile;
  const isJs = JS_SOURCE_FILE_RE.test(fileName);
  if (!isJs || sourceRunsDynamicCode(ast.sourceFile) || hasDynamicScope(ast.sourceFile)) return ast;
  const kind = isParsedAsJs(ast.sourceFile) ? undefined : ts.ScriptKind.TS;
  const parse = () => ts.createSourceFile(fileName, text, languageVersion, true, kind);
  const split = findSplit(ast.program, withDefaultClauses(parse()));
  if (split.names.size === 0) return ast;
  const astWith = (declaresUnproven: boolean): TypedAST => {
    const sourceFile = parse();
    splitVariables(sourceFile, split, declaresUnproven);
    const program = programWith(ast.program, sourceFile);
    const checker = traceTs5Checker(programTypeChecker(program));
    const syntacticDiagnostics = program.getSyntacticDiagnostics(sourceFile);
    const diagnostics = [...syntacticDiagnostics, ...program.getSemanticDiagnostics(sourceFile)];
    return { sourceFile, checker, program, diagnostics, syntacticDiagnostics };
  };
  if (!isAccepted(astWith(true))) return ast;
  const result = astWith(false);
  return isAccepted(result) ? result : ast;
}

/** How to split the variables of `file` in `original`: those whose type is certain at every name. */
function findSplit(original: ts.Program, file: ts.SourceFile): Split {
  const declared: Declared = new Map();
  for (;;) {
    const checker = programTypeChecker(programWith(original, file));
    const retyped = retypedVariables(file, checker, declared);
    const { types, uncertain, unproven } = typesOfNames(file, checker, declared);
    // The types are certain only once every store is known to the declarations.
    const changed = retyped.size > 0 ? retyped : uncertain;
    if (changed.size === 0) return splitOf(file, checker, declared, types, unproven);
    for (const [variable, primitives] of changed) {
      declared.set(variable, primitives);
      declarePrimitives(variable, primitives);
    }
  }
}
