// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9854) The edits that make the JavaScript of a TypeScript source: what is only a type goes, and `enum`, `namespace`
 * and parameter properties become the code they stand for. The rest of the text stays as it is written.
 */
import { isImportExpression } from "../../shared/import-calls.js";
import { erasedModuleSyntax, namesValue } from "../../shared/module-requests.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { unwrapTypeErasedExpression } from "../../shared/transparent-expressions.js";
import { isErased, isTypeOnly } from "../../shared/type-only-syntax.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { TextEdit } from "../edited-text.js";
import { endField, parameterFields } from "./class-members.js";
import { Holders, isEmptyHolder, isExported } from "./holders.js";
import { meanings } from "./meanings.js";
import { TextEdits } from "./text-edits.js";

export interface TypeErasure {
  readonly checker: ts.TypeChecker;
  /** The name that a file of the program with this name has as JavaScript. */
  readonly javaScriptName: (name: string) => string;
}

const HAS_HOLDER = /\b(?:enum|namespace|module)\b/;

/** The edits, in source order. `hasConstEnum` says whether a file of the program declares one. */
export function typeErasure(
  source: ts.SourceFile,
  { checker, javaScriptName }: TypeErasure,
  hasConstEnum: boolean,
): readonly TextEdit[] {
  const edits = new TextEdits(source);
  const holders = new Holders(edits, checker, meanings(checker));
  const hasHolder = HAS_HOLDER.test(source.text);
  const erased: ReadonlySet<ts.Node> = new Set(erasedModuleSyntax(checker, source));
  const isGone = (node: ts.Node): boolean =>
    erased.has(node) || isErased(node) || isEmptyHolder(node) || isCommonJsSyntax(node) || isUnusedName(node);
  /** `import a = N.b` of a type, or that no code reads. */
  const isUnusedName = (node: ts.Node): boolean =>
    ts.isImportEqualsDeclaration(node) &&
    (!namesValue(checker, checker.getSymbolAtLocation(node.name)) || (!hasExport(node) && !isRead(node.name)));

  const visit = (node: ts.Node): void => {
    if (ts.isTypeParameterDeclaration(node) || (ts.isTypeNode(node) && isTypeOnly(node))) return;
    if (isGone(node)) {
      removeWhole(node, edits);
      return;
    }
    if (ts.isEnumDeclaration(node)) {
      holders.open(node, edits.startOf(node));
      holders.members(node, visit);
      return;
    }
    if (ts.isModuleDeclaration(node)) {
      visitNamespace(node, edits.startOf(node));
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      holders.importedName(node);
      return;
    }
    if (isMemberAccess(node) && hasConstEnum && holders.constantMember(node)) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      keepNames(node, erased, edits);
      renameModule(node.moduleSpecifier);
      return;
    }
    edit(node);
    forEachChild(node, visit);
  };

  /** `start` is where the text of `node` begins, which for the B of `namespace A.B` is its name. */
  const visitNamespace = (node: ts.ModuleDeclaration, start: number): void => {
    const body = node.body as ts.ModuleBlock | ts.ModuleDeclaration;
    if (ts.isModuleBlock(body)) body.statements.forEach(visitInNamespace);
    else visitNamespace(body, edits.startOf(body));
    holders.open(node, start);
  };
  const visitInNamespace = (statement: ts.Statement): void => {
    if (isGone(statement) || !ts.canHaveModifiers(statement) || !hasExport(statement)) {
      visit(statement);
      return;
    }
    if (ts.isVariableStatement(statement)) {
      holders.exportedVariables(statement);
      statement.declarationList.declarations.filter(({ initializer }) => initializer).forEach(visit);
      return;
    }
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      removeModifiers(statement, IN_NAMESPACE, edits);
      holders.exportedDeclaration(statement);
    }
    visit(statement);
  };

  const edit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      if (hasHolder) holders.reference(node);
      return;
    }
    if (isImportExpression(node)) renameModule(node.arguments[0]);
    if (ts.isClassLike(node)) parameterFields(node, edits);
    if (ts.canHaveModifiers(node)) removeModifiers(node, TYPE_MODIFIERS, edits);
    if (ts.isExpression(node)) removeExpressionTypes(node, edits);
    removeAnnotation(node, edits);
  };

  const renameModule = (specifier: ts.Expression | undefined): void => {
    if (!specifier) return;
    const start = edits.startOf(specifier);
    if (ts.isStringLiteralLike(specifier)) {
      const name = specifier.text;
      const renamed = name.startsWith(".") ? javaScriptName(name) : name;
      if (renamed !== name) edits.replace(start, specifier.end, JSON.stringify(renamed));
      return;
    }
    edits.insert(
      start,
      '((name) => typeof name === "string" && /^\\.\\.?\\//.test(name) ? name.replace(/(?<!\\.d)\\.(m?)tsx?$/, ".$1js") : name)(',
    );
    edits.insert(specifier.end, ")");
  };

  source.statements.forEach(visit);
  const isModule = (statement: ts.Statement): boolean =>
    !isGone(statement) &&
    (ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement) ||
      hasExport(statement));
  // A file whose imports and exports were all types is still a module.
  if (ts.isExternalModule(source) && !source.statements.some(isModule))
    edits.insert(source.text.length, "\nexport {};");
  return edits.inOrder();
}

/** `import a = require("b")` and `export = a`, which a module of the language has no form for. */
const isCommonJsSyntax = (node: ts.Node): boolean =>
  (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) ||
  (ts.isExportAssignment(node) && node.isExportEquals === true);

const isMemberAccess = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

const hasExport = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true;

/** The words in front of a declaration that only TypeScript knows. */
const TYPE_MODIFIERS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PublicKeyword,
  ts.SyntaxKind.PrivateKeyword,
  ts.SyntaxKind.ProtectedKeyword,
  ts.SyntaxKind.ReadonlyKeyword,
  ts.SyntaxKind.AbstractKeyword,
  ts.SyntaxKind.OverrideKeyword,
  ts.SyntaxKind.ConstKeyword,
]);
const IN_NAMESPACE: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.ExportKeyword]);

function removeModifiers(node: ts.HasModifiers, removed: ReadonlySet<ts.SyntaxKind>, edits: TextEdits): void {
  const { modifiers = [] } = node;
  const isKept = ({ kind }: ts.ModifierLike): boolean => !removed.has(kind);
  const first = modifiers.findIndex(isKept);
  const leading = first < 0 ? modifiers.length : first;
  if (leading > 0) edits.removeStart(edits.startOf(modifiers[0]!), edits.tokenAt(modifiers[leading - 1]!.end));
  for (const modifier of modifiers.slice(leading))
    if (!isKept(modifier)) edits.remove(edits.startOf(modifier), edits.tokenAt(modifier.end));
}

/** Whether code in the scope of the declared `name` has it as a value. Any file can read what a script declares. */
function isRead(name: ts.Identifier): boolean {
  if (ts.isSourceFile(name.parent.parent) && !ts.isExternalModule(name.parent.parent)) return true;
  const reads = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name.text && node !== name && isLeftOfName(node)) ||
    forEachChild(node, reads) === true;
  return reads(name.parent.parent);
}

/** Whether `name` reads a variable, also as the first name of `import a = name.b`. */
function isLeftOfName(name: ts.Identifier): boolean {
  let whole: ts.Node = name;
  while (ts.isQualifiedName(whole.parent) && whole.parent.left === whole) whole = whole.parent;
  return ts.isImportEqualsDeclaration(whole.parent) || ts.isExportSpecifier(name.parent) || isValueReference(name);
}

function removeWhole(node: ts.Node, edits: TextEdits): void {
  const start = edits.startOf(node);
  if (!ts.isParameter(node)) {
    // The body of an `if` or a loop is a statement of its own.
    if (ts.isIfStatement(node.parent) || ts.isIterationStatement(node.parent, false))
      edits.replace(start, node.end, ";");
    else edits.removeStart(start, node.end);
    return;
  }
  const { parameters } = node.parent;
  const next = parameters[parameters.indexOf(node) + 1];
  edits.remove(start, next ? edits.startOf(next) : parameters.end);
}

/** `<T, U>` with its brackets. */
function removeTypeList(types: ts.NodeArray<ts.Node> | undefined, edits: TextEdits): void {
  if (types) edits.remove(types.pos - 1, edits.tokenAt(types.end) + 1);
}

/** What an expression says about types. */
function removeExpressionTypes(node: ts.Expression, edits: TextEdits): void {
  const operand = unwrapTypeErasedExpression(node);
  if (operand && ts.isTypeAssertionExpression(node)) {
    // Without its type, `<T>{}` could start a block and `typeof<T>x` could be one word.
    edits.replace(edits.startOf(node), edits.startOf(operand), "(");
    edits.insert(node.end, ")");
  } else if (operand && ts.isNonNullExpression(node)) edits.remove(operand.end, node.end);
  else if (operand) edits.removeTypeAfter(operand.end, node.end);
}

type Annotated = ts.Node & {
  readonly type?: ts.TypeNode;
  readonly questionToken?: ts.QuestionToken;
  readonly exclamationToken?: ts.ExclamationToken;
  readonly typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration>;
  readonly typeArguments?: ts.NodeArray<ts.TypeNode>;
};

const isAnnotated = (node: ts.Node): boolean =>
  ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node) || ts.isFunctionLike(node);

/** What a declaration or a use says about types: `x?: T`, `f<T>`. */
function removeAnnotation(node: Annotated, edits: TextEdits): void {
  removeTypeList(node.typeParameters, edits);
  removeTypeList(node.typeArguments, edits);
  if (!isAnnotated(node)) return;
  const mark = node.questionToken ?? node.exclamationToken;
  if (mark) edits.remove(edits.startOf(mark), mark.end);
  // No line may end between the parameters of an arrow function and its arrow.
  if (node.type && ts.isArrowFunction(node))
    edits.replace(node.parameters.end, edits.startOf(node.equalsGreaterThanToken), ") ");
  else if (node.type) edits.remove(node.type.pos - 1, node.type.end);
  if (ts.isPropertyDeclaration(node)) endField(node, edits);
}

/** `{ a, type B }` without what is gone. */
function keepElements(list: ts.NamedExports | ts.NamedImports, erased: ReadonlySet<ts.Node>, edits: TextEdits): void {
  const kept = (list.elements as ts.NodeArray<ts.ImportOrExportSpecifier>).filter((element) => !erased.has(element));
  if (kept.length < list.elements.length)
    edits.replace(edits.startOf(list), list.end, `{ ${kept.map((element) => element.getText()).join(", ")} }`);
}

/** Takes the names that are gone out of an import or an export that stays. */
function keepNames(
  node: ts.ImportDeclaration | ts.ExportDeclaration,
  erased: ReadonlySet<ts.Node>,
  edits: TextEdits,
): void {
  if (ts.isImportDeclaration(node)) keepBindings(node.importClause, erased, edits);
  else if (node.exportClause && ts.isNamedExports(node.exportClause)) keepElements(node.exportClause, erased, edits);
}

function keepBindings(clause: ts.ImportClause | undefined, erased: ReadonlySet<ts.Node>, edits: TextEdits): void {
  const bindings = clause?.namedBindings;
  if (!clause || !bindings) return;
  const isGone = ts.isNamespaceImport(bindings)
    ? erased.has(bindings)
    : bindings.elements.every((element) => erased.has(element));
  if (isGone) {
    edits.replace(clause.name!.end, clause.end, "");
    return;
  }
  if (ts.isNamedImports(bindings)) keepElements(bindings, erased, edits);
  if (clause.name && erased.has(clause.name)) edits.replace(edits.startOf(clause), edits.startOf(bindings), "");
}
