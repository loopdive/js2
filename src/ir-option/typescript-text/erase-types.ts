// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9854) The edits that make the JavaScript of a TypeScript source: what is only a type goes, and `enum`, `namespace`
 * and parameter properties become the code they stand for. The rest of the text stays as it is written.
 */
import type { SourceEdits } from "../../checker/source-edits.js";
import { isImportExpression } from "../../shared/import-calls.js";
import { erasedModuleSyntax, namesValue } from "../../shared/module-requests.js";
import { unwrapTypeErasedExpression } from "../../shared/transparent-expressions.js";
import { isErased, isTypeOnly } from "../../shared/type-only-syntax.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { TextEdit } from "../edited-text.js";
import { parameterFields } from "./class-members.js";
import { Holders, isEmptyHolder, isExported } from "./holders.js";
import { meanings } from "./meanings.js";
import { isCommonJsSyntax, isRead, keepNames, renameModule } from "./module-syntax.js";
import { isOlderDecorator, OLDER_DECORATOR_HELPERS, olderDecorators, removeDecorator } from "./older-decorators.js";
import { TextEdits } from "./text-edits.js";

/** What the files of a program have in common. */
export interface TypeErasure {
  readonly checker: ts.TypeChecker;
  /** The name that a file of the program with this name has as JavaScript. */
  readonly javaScriptName: ((name: string) => string) | undefined;
  /** Whether a file of the program can declare an `enum`. */
  readonly hasEnum: boolean;
  /** Whether a file of the program is written in JavaScript. */
  readonly hasJavaScript: boolean;
  /** (#10162) Whether decorators are TypeScript's older ones. */
  readonly olderDecorators: boolean;
}

/** Without these words there is no holder, and no name needs a look. */
const HOLDER_WORD = /\b(?:enum|namespace|module)\b/;

/** The edits, in source order, with those of `stores`. */
export function typeErasure(
  source: ts.SourceFile,
  { checker, javaScriptName, hasEnum, hasJavaScript, olderDecorators: isOlder }: TypeErasure,
  stores?: SourceEdits,
): readonly TextEdit[] {
  const edits = new TextEdits(source, stores);
  const holders = new Holders(edits, checker, meanings(checker));
  const hasHolder = HOLDER_WORD.test(source.text);
  const erased: ReadonlySet<ts.Node> = new Set(erasedModuleSyntax(checker, source));
  /** Only TypeScript puts the values of a `const enum` in the place of its uses. */
  const isForJavaScript = (node: ts.Node): boolean =>
    hasJavaScript && ts.isEnumDeclaration(node) && ts.isSourceFile(node.parent) && isExported(node);
  const isGone = (node: ts.Node): boolean =>
    erased.has(node) ||
    isErased(node) ||
    (isEmptyHolder(node) && !isForJavaScript(node)) ||
    isCommonJsSyntax(node) ||
    isUnusedName(node);
  /** `import a = N.b` of a type, or that no code reads. */
  const isUnusedName = (node: ts.Node): boolean =>
    ts.isImportEqualsDeclaration(node) &&
    (!namesValue(checker, checker.getSymbolAtLocation(node.name)) ||
      (!isExported(node as ts.ImportEqualsDeclaration) && !isRead(node.name)));

  let decorates = false;
  const textOf = (expression: ts.Expression): string => edits.textWith(expression, () => visit(expression));

  const visit = (node: ts.Node): void => {
    if (ts.isTypeParameterDeclaration(node) || (ts.isTypeNode(node) && isTypeOnly(node))) return;
    if (isGone(node)) {
      removeWhole(node, edits);
      return;
    }
    if (isOlder && isOlderDecorator(node)) {
      removeDecorator(node, edits);
      return;
    }
    write(node);
    if (isOlder && ts.isClassDeclaration(node) && olderDecorators(node, { edits, textOf })) decorates = true;
    edits.end(node);
  };
  const write = (node: ts.Node): void => {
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
    if (isMemberAccess(node) && hasEnum && holders.constantMember(node)) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      keepNames(node, erased, edits);
      if (javaScriptName) renameModule(node.moduleSpecifier, javaScriptName, edits);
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
    if (isGone(statement) || !ts.canHaveModifiers(statement) || !isExported(statement as ts.DeclarationStatement)) {
      visit(statement);
      return;
    }
    if (ts.isVariableStatement(statement)) {
      holders.exportedVariables(statement);
      statement.declarationList.declarations.filter(({ initializer }) => initializer).forEach(visit);
      edits.end(statement);
      return;
    }
    const isNamed = ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement);
    if (isNamed) removeModifiers(statement, IN_NAMESPACE, edits);
    visit(statement);
    if (isNamed) holders.exportedDeclaration(statement);
  };

  const edit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      if (hasHolder) holders.reference(node);
      return;
    }
    if (javaScriptName && isImportExpression(node)) renameModule(node.arguments[0], javaScriptName, edits);
    if (ts.isClassLike(node)) parameterFields(node, edits);
    if (ts.canHaveModifiers(node)) removeModifiers(node, TYPE_MODIFIERS, edits);
    if (ts.isExpression(node)) removeExpressionTypes(node, edits);
    removeAnnotation(node, edits);
  };

  source.statements.forEach(visit);
  const isModule = (statement: ts.Statement): boolean =>
    !isGone(statement) &&
    (ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement) ||
      isExported(statement as ts.DeclarationStatement));
  // A file whose imports and exports were all types is still a module.
  if (ts.isExternalModule(source) && !source.statements.some(isModule))
    edits.insert(source.text.length, "\nexport {};");
  if (decorates) edits.insert(source.text.length, OLDER_DECORATOR_HELPERS);
  return edits.inOrder();
}

const isMemberAccess = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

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
  if (leading > 0) edits.remove(edits.startOf(modifiers[0]!), edits.tokenAt(modifiers[leading - 1]!.end));
  for (const modifier of modifiers.slice(leading))
    if (!isKept(modifier)) edits.remove(edits.startOf(modifier), edits.tokenAt(modifier.end));
}

function removeWhole(node: ts.Node, edits: TextEdits): void {
  const start = edits.startOf(node);
  if (!ts.isParameter(node)) {
    // The body of an `if` or a loop is a statement of its own.
    if (ts.isIfStatement(node.parent) || ts.isIterationStatement(node.parent, false))
      edits.replace(start, node.end, ";");
    else edits.remove(start, node.end);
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
  } else if (operand) edits.remove(operand.end, node.end);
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
  // `return <T>` can end a line, `return` cannot.
  if (node.typeParameters && ts.isArrowFunction(node)) {
    const end = edits.tokenAt(node.typeParameters.end) + 1;
    edits.remove(end, edits.tokenAt(end));
  }
  removeTypeList(node.typeArguments, edits);
  if (!isAnnotated(node)) return;
  const mark = node.questionToken ?? node.exclamationToken;
  if (mark) edits.remove(edits.startOf(mark), mark.end);
  // No line may end between the parameters of an arrow function and its arrow.
  if (node.type && ts.isArrowFunction(node))
    edits.replace(node.parameters.end, edits.startOf(node.equalsGreaterThanToken), ") ");
  else if (node.type) edits.remove(node.type.pos - 1, node.type.end);
}
