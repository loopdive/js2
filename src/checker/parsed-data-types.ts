// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8916) `JSON.parse(text) as Order`: nothing checks that the value is an `Order`. It may have other members, lack some,
 * or hold `null` for a number, and JavaScript then answers what is there. Codegen gives a declared object type a fixed
 * layout, which such a value does not have. So a type that describes plain data, and that a value of unknown type
 * reaches, becomes `any` wherever the program names it: its values are then ordinary JavaScript objects.
 *
 * The program was checked before, so its type errors are reported. The text of a file stays, for positions.
 */
import { forEachChild, ts } from "../ts-api.js";
import { programWith } from "./edited-program.js";
import { DECLARES_ALIAS } from "./fixed-width-types.js";
import type { MultiTypedAST, TypedAST } from "./index.js";
import { programTypeChecker } from "./program-type-checker.js";
import { SourceEdits } from "./source-edits.js";

/** `ast`, or what it is once the types that parsed JSON reaches are `any`. */
export function withParsedDataAsAny(ast: TypedAST): TypedAST {
  const program = programWithDataAsAny(ast, [ast.sourceFile]);
  return program ? { ...ast, ...program, sourceFile: program.program.getSourceFile(ast.sourceFile.fileName)! } : ast;
}

/** {@link withParsedDataAsAny} for a program of several files. */
export function withParsedDataAsAnyInFiles(ast: MultiTypedAST): MultiTypedAST {
  const program = programWithDataAsAny(ast, ast.sourceFiles);
  if (!program) return ast;
  const fileOf = ({ fileName }: ts.SourceFile) => program.program.getSourceFile(fileName)!;
  return { ...ast, ...program, sourceFiles: ast.sourceFiles.map(fileOf), entryFile: fileOf(ast.entryFile) };
}

function programWithDataAsAny(
  { program: checked, checker }: Pick<TypedAST, "program" | "checker">,
  sources: readonly ts.SourceFile[],
): Pick<TypedAST, "program" | "checker"> | undefined {
  // The edits of #8930 are in the tree and not in the text that is parsed again here.
  if (!sources.some(({ text }) => text.includes("JSON")) || sources.some(({ text }) => DECLARES_ALIAS.test(text)))
    return undefined;
  const reached = typesOfParsedData(checker, sources);
  if (reached.size === 0) return undefined;
  const edited = sources.flatMap((source) => {
    const edits = new SourceEdits();
    nameAsAny(source, checker, reached, edits);
    if (edits.size === 0) return [];
    const fresh = parsedAgain(source);
    edits.apply(fresh);
    return [fresh];
  });
  const program = programWith(checked, edited);
  return { program, checker: programTypeChecker(program) };
}

function parsedAgain(source: ts.SourceFile): ts.SourceFile {
  const { fileName, text, languageVersion } = source;
  const { scriptKind } = source as { scriptKind?: ts.ScriptKind };
  return ts.createSourceFile(fileName, text, languageVersion, true, scriptKind);
}

/** The statements of `source` that its author wrote: the compiler's own text declares names that start with `__js2`. */
const ownStatements = (source: ts.SourceFile): ts.Statement[] =>
  source.statements.filter(
    (statement) => !(ts.isFunctionDeclaration(statement) && statement.name?.text.startsWith("__js2")),
  );

/** The data types, and the type parameters, that a value of unknown type reaches; none if the program parses no JSON. */
function typesOfParsedData(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]): ReadonlySet<ts.Symbol> {
  const reached = new Set<ts.Symbol>();
  let parsesJson = false;

  const reach = (type: ts.Type | undefined): void => {
    if (type === undefined) return;
    if (type.isUnionOrIntersection()) {
      type.types.forEach(reach);
      return;
    }
    type.aliasTypeArguments?.forEach(reach);
    if (isReference(type)) checker.getTypeArguments(type).forEach(reach);
    const { symbol } = type;
    if (symbol === undefined || reached.has(symbol)) return;
    if (type.flags & ts.TypeFlags.TypeParameter) reached.add(symbol);
    else if (describesData(type, checker)) {
      reached.add(symbol);
      for (const property of checker.getPropertiesOfType(type)) reach(checker.getTypeOfSymbol(property));
      for (const { type: value } of checker.getIndexInfosOfType(type)) reach(value);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "parse" && node.expression.getText() === "JSON")
      parsesJson = true;
    if (ts.isExpression(node)) {
      const type = checker.getTypeAtLocation(node);
      if (holdsUnknown(type, checker)) reach(checker.getContextualType(node));
      if (ts.isCallOrNewExpression(node)) {
        // `parsed.filter((line: Line) => …)`: the callee calls its argument with what it has.
        if (isUnknown(checker.getTypeAtLocation(node.expression)))
          for (const argument of node.arguments ?? []) parameterTypes(argument, checker).forEach(reach);
        // `load<Order>(text)`, whose own text says `JSON.parse(text) as T`.
        const declared = checker.getResolvedSignature(node)?.getDeclaration()?.type;
        if (declared && namesOneOf(declared, reached, checker)) reach(type);
      }
    }
    forEachChild(node, visit);
  };
  for (let size = -1; size !== reached.size; ) {
    size = reached.size;
    for (const source of sources) ownStatements(source).forEach(visit);
    if (!parsesJson) return new Set();
  }
  return reached;
}

const isUnknown = (type: ts.Type): boolean => (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;

const isReference = (type: ts.Type): type is ts.TypeReference =>
  ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;

/** Whether `type` is unknown, or an array, promise or the like of unknown values. */
const holdsUnknown = (type: ts.Type, checker: ts.TypeChecker): boolean =>
  isUnknown(type) || (isReference(type) && checker.getTypeArguments(type).some(isUnknown));

const parameterTypes = (value: ts.Expression, checker: ts.TypeChecker): ts.Type[] =>
  checker
    .getTypeAtLocation(value)
    .getCallSignatures()
    .flatMap((signature) =>
      signature.parameters.map((parameter) => checker.getTypeOfSymbolAtLocation(parameter, value)),
    );

/** Whether the program itself declares `type` as an object of values that are no functions. */
function describesData(type: ts.Type, checker: ts.TypeChecker): boolean {
  const declarations = type.symbol.declarations ?? [];
  return (
    declarations.length > 0 &&
    declarations.every(
      (declaration) =>
        (ts.isInterfaceDeclaration(declaration) || ts.isTypeLiteralNode(declaration)) &&
        !declaration.getSourceFile().isDeclarationFile,
    ) &&
    type.getCallSignatures().length === 0 &&
    type.getConstructSignatures().length === 0 &&
    checker
      .getPropertiesOfType(type)
      .every(
        (property) => checker.getNonNullableType(checker.getTypeOfSymbol(property)).getCallSignatures().length === 0,
      )
  );
}

/** Whether the type `node` is written with one of `symbols`. */
function namesOneOf(node: ts.Node, symbols: ReadonlySet<ts.Symbol>, checker: ts.TypeChecker): boolean {
  if (ts.isTypeReferenceNode(node)) {
    const { symbol } = checker.getTypeFromTypeNode(node);
    if (symbol && symbols.has(symbol)) return true;
  }
  return forEachChild(node, (child) => namesOneOf(child, symbols, checker) || undefined) ?? false;
}

/** The library's types that give an object type's members other modifiers. */
const SAME_MEMBERS = new Set(["Partial", "Required", "Readonly", "Pick", "Omit"]);

/** Plans `any` for each type of `source` that is one of `reached`, and for the members of the interfaces among them. */
function nameAsAny(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  reached: ReadonlySet<ts.Symbol>,
  edits: SourceEdits,
): void {
  const isReached = (node: ts.TypeNode): boolean => {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && SAME_MEMBERS.has(node.typeName.text))
      return node.typeArguments !== undefined && isReached(node.typeArguments[0]!);
    if (!ts.isTypeReferenceNode(node) && !ts.isTypeLiteralNode(node)) return false;
    const { symbol, flags } = checker.getTypeFromTypeNode(node);
    return symbol !== undefined && (flags & ts.TypeFlags.TypeParameter) === 0 && reached.has(symbol);
  };
  const isMemberOfReached = ({ parent }: ts.Node): boolean =>
    ts.isPropertySignature(parent) && ts.isInterfaceDeclaration(parent.parent) && declaresReached(parent.parent);
  const declaresReached = ({ name }: ts.InterfaceDeclaration): boolean => {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol !== undefined && reached.has(symbol);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) && (isReached(node) || isMemberOfReached(node)))
      edits.add(node, { kind: "type", text: "any" });
    else if (!(ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.KeyOfKeyword)) forEachChild(node, visit);
  };
  ownStatements(source).forEach(visit);
}
