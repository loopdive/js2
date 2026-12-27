// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9988) What of TypeScript's own syntax stands in a JavaScript file. Its parser accepts that there, and its program
 * reports it, with these codes and texts.
 */
import { forEachChild, ts } from "../ts-api.js";

const { SyntaxKind } = ts;
/** Not among TypeScript's public functions: the part of a node that an error marks, such as a class's name. */
const { getErrorSpanForNode } = ts as unknown as {
  getErrorSpanForNode(file: ts.SourceFile, node: ts.Node): ts.TextSpan;
};

interface Finding {
  readonly at: ts.Node | ts.NodeArray<ts.Node>;
  readonly code: number;
  readonly text: string;
  readonly related?: Finding;
}

const onlyInTypeScript = (at: Finding["at"], code: number, what: string): Finding => ({
  at,
  code,
  text: `${what} can only be used in TypeScript files.`,
});
const declaration = (at: ts.Node, keyword: string) => onlyInTypeScript(at, 8006, `'${keyword}' declarations`);
const modifier = (at: ts.Node) => onlyInTypeScript(at, 8009, `The '${ts.tokenToString(at.kind)}' modifier`);

/** The functions that JavaScript has too. */
const isJavaScriptFunction = (node: ts.Node): boolean =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isConstructorDeclaration(node) ||
  ts.isAccessor(node);

/** Whether JavaScript has a declaration such as `node`, though without a type or a `?`. */
const isDeclaration = (node: ts.Node): boolean =>
  isJavaScriptFunction(node) ||
  ts.isParameter(node) ||
  ts.isPropertyDeclaration(node) ||
  ts.isVariableDeclaration(node);

type Rule<T extends ts.Node> = (node: T) => Finding | undefined;
const always = (code: number, what: string) => (at: ts.Node) => onlyInTypeScript(at, code, what);
const unlessItHasABody: Rule<ts.FunctionLikeDeclaration> = (node) =>
  node.body ? undefined : onlyInTypeScript(node, 8017, "Signature declarations");
const ifOnlyForTypes =
  (keyword: string): Rule<ts.ExportDeclaration | ts.ImportOrExportSpecifier> =>
  (node) =>
    node.isTypeOnly ? declaration(node, keyword) : undefined;

/** What a node of some kinds is that JavaScript does not have. */
const RULES: ReadonlyMap<ts.SyntaxKind, Rule<never>> = new Map<ts.SyntaxKind, Rule<never>>([
  [
    SyntaxKind.ImportClause,
    (node: ts.ImportClause) => (node.isTypeOnly ? declaration(node.parent, "import type") : undefined),
  ],
  [SyntaxKind.ExportDeclaration, ifOnlyForTypes("export type")],
  [SyntaxKind.ImportSpecifier, ifOnlyForTypes("import...type")],
  [SyntaxKind.ExportSpecifier, ifOnlyForTypes("export...type")],
  [SyntaxKind.ImportEqualsDeclaration, always(8002, "'import ... ='")],
  [
    SyntaxKind.ExportAssignment,
    (node: ts.ExportAssignment) => (node.isExportEquals ? onlyInTypeScript(node, 8003, "'export ='") : undefined),
  ],
  [
    SyntaxKind.HeritageClause,
    (node: ts.HeritageClause) =>
      node.token === SyntaxKind.ImplementsKeyword ? onlyInTypeScript(node, 8005, "'implements' clauses") : undefined,
  ],
  [SyntaxKind.InterfaceDeclaration, (node: ts.Node) => declaration(node, "interface")],
  [
    SyntaxKind.ModuleDeclaration,
    (node: ts.Node) => declaration(node, node.flags & ts.NodeFlags.Namespace ? "namespace" : "module"),
  ],
  [SyntaxKind.EnumDeclaration, (node: ts.Node) => declaration(node, "enum")],
  [SyntaxKind.TypeAliasDeclaration, always(8008, "Type aliases")],
  [SyntaxKind.Constructor, unlessItHasABody],
  [SyntaxKind.MethodDeclaration, unlessItHasABody],
  [SyntaxKind.FunctionDeclaration, unlessItHasABody],
  [SyntaxKind.NonNullExpression, always(8013, "Non-null assertions")],
  [SyntaxKind.AsExpression, ({ type }: ts.AsExpression) => onlyInTypeScript(type, 8016, "Type assertion expressions")],
  [
    SyntaxKind.SatisfiesExpression,
    ({ type }: ts.SatisfiesExpression) => onlyInTypeScript(type, 8037, "Type satisfaction expressions"),
  ],
]);

/** What `node` is that JavaScript does not have. Nothing inside it is reported then. */
function typeScriptNode(node: ts.Node, parent: ts.Node): Finding | undefined {
  const { type, questionToken } = parent as { type?: ts.Node; questionToken?: ts.Node };
  if (type === node && isDeclaration(parent)) return onlyInTypeScript(node, 8010, "Type annotations");
  if (questionToken === node && isDeclaration(parent)) return modifier(node);
  return (RULES.get(node.kind) as Rule<ts.Node> | undefined)?.(node);
}

/** What the list `nodes` of `parent` is that JavaScript does not have. Its nodes count too where it is nothing. */
function typeScriptList(nodes: ts.NodeArray<ts.Node>, parent: ts.Node): readonly Finding[] | undefined {
  const lists = parent as { typeParameters?: unknown; typeArguments?: unknown; modifiers?: unknown };
  if (nodes === lists.typeParameters) return [onlyInTypeScript(nodes, 8004, "Type parameter declarations")];
  if (nodes === lists.typeArguments) return [onlyInTypeScript(nodes, 8011, "Type arguments")];
  if (nodes !== lists.modifiers) return undefined;
  if (ts.isParameter(parent))
    return nodes.some(ts.isModifier) ? [onlyInTypeScript(nodes, 8012, "Parameter modifiers")] : undefined;
  const isShared = sharedModifiers(parent);
  return isShared && nodes.filter((node) => ts.isModifier(node) && !isShared.has(node.kind)).map(modifier);
}

const { AccessorKeyword, AsyncKeyword, ConstKeyword, DefaultKeyword, ExportKeyword, StaticKeyword } = SyntaxKind;
const OF_PROPERTIES: ReadonlySet<ts.SyntaxKind> = new Set([StaticKeyword, AccessorKeyword]);
const OF_DECLARATIONS: ReadonlySet<ts.SyntaxKind> = new Set([
  ...OF_PROPERTIES,
  AsyncKeyword,
  DefaultKeyword,
  ExportKeyword,
]);
const OF_VARIABLES: ReadonlySet<ts.SyntaxKind> = new Set([...OF_DECLARATIONS, ConstKeyword]);

/** The modifiers that JavaScript has too on a declaration such as `node`. */
function sharedModifiers(node: ts.Node): ReadonlySet<ts.SyntaxKind> | undefined {
  if (ts.isPropertyDeclaration(node)) return OF_PROPERTIES;
  if (ts.isVariableStatement(node)) return OF_VARIABLES;
  return ts.isClassLike(node) || isJavaScriptFunction(node) ? OF_DECLARATIONS : undefined;
}

/** A decorator where neither language has one. */
function misplacedDecorator(node: ts.Node): Finding | undefined {
  const { modifiers } = node as { modifiers?: readonly ts.ModifierLike[] };
  if (!modifiers) return undefined;
  const first = modifiers.findIndex(ts.isDecorator);
  if (first < 0) return undefined;
  const misplaced = { at: modifiers[first], code: 1206, text: "Decorators are not valid here." };
  if (!ts.canHaveDecorators(node) || ts.isParameter(node)) return misplaced;
  const exported = modifiers.findIndex(({ kind }) => kind === ExportKeyword);
  if (!ts.isClassDeclaration(node) || exported < 0) return undefined;
  if (first > exported)
    return first < modifiers.findIndex(({ kind }) => kind === DefaultKeyword) ? misplaced : undefined;
  const trailing = modifiers.findIndex((each, i) => i > exported && ts.isDecorator(each));
  if (trailing < 0) return undefined;
  return {
    at: modifiers[trailing],
    code: 8038,
    text: "Decorators may not appear after 'export' or 'export default' if they also appear before 'export'.",
    related: { at: modifiers[first], code: 1486, text: "Decorator used before 'export' here." },
  };
}

function findingsIn(file: ts.SourceFile): readonly Finding[] {
  const found: Finding[] = [];
  const pending: ts.Node[] = [file];
  let parent: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    const own = typeScriptNode(node, parent!);
    if (own) found.push(own);
    else pending.push(node);
  };
  const visitList = (nodes: ts.NodeArray<ts.Node>): void => {
    const own = typeScriptList(nodes, parent!);
    if (own) found.push(...own);
    else nodes.forEach(visit);
  };
  while ((parent = pending.pop())) {
    const decorator = misplacedDecorator(parent);
    if (decorator) found.push(decorator);
    forEachChild(parent, visit, visitList);
  }
  return found;
}

/** TypeScript's syntax in the JavaScript file `file`, and decorators where neither language has them. */
export function typeScriptOnlySyntax(file: ts.SourceFile): ts.DiagnosticWithLocation[] {
  const reported = ({ at, code, text, related }: Finding): ts.DiagnosticWithLocation => {
    const { start, length } = "kind" in at ? getErrorSpanForNode(file, at) : { start: at.pos, length: at.end - at.pos };
    const relatedInformation = related && [reported(related)];
    return { file, start, length, messageText: text, category: ts.DiagnosticCategory.Error, code, relatedInformation };
  };
  return findingsIn(file).map(reported);
}
