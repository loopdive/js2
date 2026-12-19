// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 (#8053 PR B) — program-level certification of the standalone DOM
// capability (#4576 dom@1, #4577 dom-interaction@1). A leaf module: selection,
// lowering and codegen planning consume one node-identity plan without
// importing either codegen or the JavaScript runtime. Authority comes from the
// checker (lib-owned declarations) and the #8156 operation table, never from
// source names.

import { ts, forEachChild } from "../ts-api.js";
import { buildIrUnitInventory, terminalIrUnitsForSource } from "./identity.js";
import type { IrModuleCapabilityExternValueKind } from "./module-binding-value-kinds.js";
import {
  DOM_CAPABILITY_HEADERS,
  DOM_CAPABILITY_IMPORT_NAMES,
  DOM_INTERACTION_IMPORT_NAMES,
  domCapabilityOps,
  type DomCapabilityActionImportName,
  type DomCapabilityId,
  type DomCapabilityImportName,
  type DomCapabilityOp,
} from "../shared/contracts/dom-capability-ops.js";

/**
 * A certified handle's family, which is the `className` of its
 * `capability-extern` value kind. `HTMLElement` is the one element handle:
 * `Node`, `Element` and every lib `HTML*Element` share it, so
 * `el.innerHTML` on an `HTMLDivElement` certifies the `Element_set_innerHTML`
 * import.
 */
type IrStandaloneDomClassName = "Document" | "HTMLElement" | "CSSStyleDeclaration";

export type IrStandaloneDomOperation =
  | {
      readonly kind: "global-get";
      readonly importName: DomCapabilityActionImportName<"global">;
      readonly identifier: ts.Identifier;
      readonly resultClass: "Document";
    }
  | {
      readonly kind: "member-get";
      readonly importName: DomCapabilityActionImportName<"get">;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverClass: "Document" | "HTMLElement";
      readonly resultClass: "HTMLElement" | "CSSStyleDeclaration";
    }
  | {
      readonly kind: "member-set";
      readonly importName: DomCapabilityActionImportName<"set">;
      readonly assignment: ts.BinaryExpression;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverClass: "HTMLElement" | "CSSStyleDeclaration";
      /** This exact provider projects a native `$AnyString` at the boundary. */
      readonly valueBoundary: "native-string";
    }
  | {
      readonly kind: "member-call";
      readonly importName: DomCapabilityActionImportName<"method">;
      readonly call: ts.CallExpression;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverClass: "Document" | "HTMLElement";
      readonly resultClass: "HTMLElement" | null;
      readonly argumentBoundaries:
        | readonly ["native-string"]
        | readonly ["dom-handle"]
        | readonly ["native-string", "native-callback-zero-void", "nullish"];
    };

/**
 * Closed capability plan over one program's sources. `operation(node)` accepts
 * only nodes of `sourceFiles`; callers must not re-derive authorization from
 * names or checker types after this plan has been built.
 */
export interface IrStandaloneDomCapabilityPlan {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly imports: ReadonlySet<DomCapabilityImportName>;
  /** True only for the complete two-import interaction extension. */
  readonly requiresInteraction: boolean;
  operation(node: ts.Node): IrStandaloneDomOperation | undefined;
  /** The certified host reference a lib DOM type stands for, never the dynamic carrier. */
  handleType(type: ts.Type): IrModuleCapabilityExternValueKind | undefined;
  /**
   * Certify a nullable DOM module slot by provenance: the declaration's null
   * initializer, or `writeValue` when it is null or a certified producer result.
   */
  moduleBinding(
    declaration: ts.VariableDeclaration,
    writeValue?: ts.Expression,
  ): IrModuleCapabilityExternValueKind | undefined;
}

export function isLibraryDeclaration(node: ts.Node): boolean {
  const source = node.getSourceFile();
  if (!source.isDeclarationFile) return false;
  // The in-memory checker concatenates the web libraries into `lib.d.ts`;
  // ordinary TypeScript Programs retain `lib.dom.d.ts`. Do not accept a user
  // ambient declaration merely because it happens to use a DOM-shaped name.
  const normalized = source.fileName.replace(/\\/g, "/");
  return normalized === "lib.d.ts" || normalized.endsWith("/lib.d.ts") || normalized.endsWith("/lib.dom.d.ts");
}

export function declarationsAreLibraryOwned(symbol: ts.Symbol | undefined): boolean {
  const declarations = symbol?.declarations;
  return declarations !== undefined && declarations.length > 0 && declarations.every(isLibraryDeclaration);
}

/** The family of a lib interface the table names as a receiver (`Element`, `Node`, …). */
function libInterfaceFamily(name: string): IrStandaloneDomClassName | undefined {
  switch (name) {
    case "Document":
    case "CSSStyleDeclaration":
      return name;
    case "Node":
    case "Element":
    case "HTMLElement":
      return "HTMLElement";
    default:
      return undefined;
  }
}

/** `HTMLDivElement` and its siblings: a lib interface whose base chain reaches lib `HTMLElement`. */
function extendsLibHtmlElement(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (!type.isClassOrInterface()) return false;
  return checker.getBaseTypes(type).some((base) => {
    const symbol = base.getSymbol();
    return (
      (symbol?.name === "HTMLElement" && declarationsAreLibraryOwned(symbol)) || extendsLibHtmlElement(base, checker)
    );
  });
}

function domHandleFamily(type: ts.Type, checker: ts.TypeChecker): IrStandaloneDomClassName | undefined {
  if ((type.flags & ts.TypeFlags.Object) === 0 || type.isUnion() || type.isIntersection()) return undefined;
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (!declarationsAreLibraryOwned(symbol)) return undefined;
  return libInterfaceFamily(symbol!.name) ?? (extendsLibHtmlElement(type, checker) ? "HTMLElement" : undefined);
}

const handleKind = (className: IrStandaloneDomClassName): IrModuleCapabilityExternValueKind =>
  Object.freeze({ kind: "capability-extern", capability: "dom", className });

const DOM_HANDLE_KINDS: Readonly<Record<IrStandaloneDomClassName, IrModuleCapabilityExternValueKind>> = Object.freeze({
  Document: handleKind("Document"),
  HTMLElement: handleKind("HTMLElement"),
  CSSStyleDeclaration: handleKind("CSSStyleDeclaration"),
});

function domHandleType(type: ts.Type, checker: ts.TypeChecker): IrModuleCapabilityExternValueKind | undefined {
  const className = domHandleFamily(type, checker);
  return className === undefined ? undefined : DOM_HANDLE_KINDS[className];
}

export function exactDomClassName(expr: ts.Expression, checker: ts.TypeChecker): IrStandaloneDomClassName | undefined {
  return domHandleFamily(checker.getTypeAtLocation(expr), checker);
}

function isExactlyString(expr: ts.Expression, checker: ts.TypeChecker): boolean {
  const type = checker.getTypeAtLocation(expr);
  return (
    !type.isUnion() && !type.isIntersection() && (type.flags & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral)) !== 0
  );
}

function containingTopLevelFunction(node: ts.Node): ts.FunctionDeclaration | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isSourceFile(current)) {
    if (ts.isFunctionDeclaration(current) && current.body && ts.isSourceFile(current.parent)) return current;
    if (ts.isFunctionLike(current)) {
      // Provider-owned event listeners are the only nested executable syntax
      // in this capability plan. The dedicated callback resolver proves their
      // captures/body; this structural check prevents a nested helper with the
      // same DOM spelling from borrowing its owner.
      const call: ts.Node = current.parent;
      if (
        !ts.isArrowFunction(current) ||
        !ts.isCallExpression(call) ||
        call.arguments[1] !== current ||
        !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.name.text !== "addEventListener"
      ) {
        return undefined;
      }
    }
    current = current.parent;
  }
  return undefined;
}

export function ambientDocumentSymbol(node: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (node.text !== "document") return undefined;
  const symbol = checker.getSymbolAtLocation(node);
  if (!declarationsAreLibraryOwned(symbol)) return undefined;
  const declarations = symbol!.declarations!;
  if (!declarations.every(ts.isVariableDeclaration)) return undefined;
  return exactDomClassName(node, checker) === "Document" ? symbol : undefined;
}

function declaringInterfaceIs(declaration: ts.Node, expectedOwner: string): boolean {
  const parent = declaration.parent;
  return (
    (ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent)) &&
    parent.name !== undefined &&
    parent.name.text === expectedOwner
  );
}

function memberIsLibraryOwned(
  access: ts.PropertyAccessExpression,
  expectedOwner: string,
  checker: ts.TypeChecker,
): boolean {
  const symbol = checker.getSymbolAtLocation(access.name);
  if (!declarationsAreLibraryOwned(symbol)) return false;
  return symbol!.declarations!.every((declaration) => declaringInterfaceIs(declaration, expectedOwner));
}

function resolvedCallIsLibraryOwned(
  call: ts.CallExpression,
  member: string,
  expectedOwner: string,
  checker: ts.TypeChecker,
): boolean {
  const declaration = checker.getResolvedSignature(call)?.getDeclaration();
  if (!declaration || !isLibraryDeclaration(declaration)) return false;
  const name = "name" in declaration ? declaration.name : undefined;
  return !!name && ts.isIdentifier(name) && name.text === member && declaringInterfaceIs(declaration, expectedOwner);
}

function exactAssignment(access: ts.PropertyAccessExpression): ts.BinaryExpression | undefined {
  const parent = access.parent;
  return ts.isBinaryExpression(parent) &&
    parent.left === access &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? parent
    : undefined;
}

function exactCall(access: ts.PropertyAccessExpression): ts.CallExpression | undefined {
  const parent = access.parent;
  return ts.isCallExpression(parent) && parent.expression === access ? parent : undefined;
}

/** A plain call: no `?.`, no type arguments, no spread. */
function isPlainCall(call: ts.CallExpression): boolean {
  return !call.questionDotToken && (call.typeArguments?.length ?? 0) === 0 && !call.arguments.some(ts.isSpreadElement);
}

function fixedCall(access: ts.PropertyAccessExpression, arity: number): ts.CallExpression | undefined {
  const call = exactCall(access);
  return call && isPlainCall(call) && call.arguments.length === arity ? call : undefined;
}

function unwrapDomGuardExpression(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  return expr;
}

function isDocumentTypeofGuardOperand(expr: ts.Expression): boolean {
  expr = unwrapDomGuardExpression(expr);
  const operand = ts.isTypeOfExpression(expr) ? unwrapDomGuardExpression(expr.expression) : undefined;
  return operand !== undefined && ts.isIdentifier(operand) && operand.text === "document";
}

export function conditionRequiresDocumentPresence(expr: ts.Expression): boolean {
  expr = unwrapDomGuardExpression(expr);
  if (!ts.isBinaryExpression(expr)) return false;
  if (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return conditionRequiresDocumentPresence(expr.left) || conditionRequiresDocumentPresence(expr.right);
  }
  if (
    expr.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsToken &&
    expr.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    return false;
  }
  const left = unwrapDomGuardExpression(expr.left);
  const right = unwrapDomGuardExpression(expr.right);
  return (
    (isDocumentTypeofGuardOperand(left) && ts.isStringLiteralLike(right) && right.text === "undefined") ||
    (isDocumentTypeofGuardOperand(right) && ts.isStringLiteralLike(left) && left.text === "undefined")
  );
}

// ── Operations ──────────────────────────────────────────────────────────────

const DOM_OPS: readonly DomCapabilityOp[] = (Object.keys(DOM_CAPABILITY_HEADERS) as DomCapabilityId[]).flatMap((id) =>
  domCapabilityOps(id),
);

/** The table row a member access spells: its syntactic action, member and receiver family. */
function memberRow(
  access: ts.PropertyAccessExpression,
  receiverClass: IrStandaloneDomClassName,
): DomCapabilityOp | undefined {
  const action = exactCall(access) ? "method" : exactAssignment(access) ? "set" : "get";
  return DOM_OPS.find(
    (op) =>
      op.action === action &&
      op.member === access.name.text &&
      op.className !== null &&
      libInterfaceFamily(op.className) === receiverClass,
  );
}

/** The nodes one operation is keyed on, and the operation. */
type DomRegistration = readonly [nodes: readonly ts.Node[], operation: IrStandaloneDomOperation];

function createElementOperation(
  access: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const call = fixedCall(access, 1);
  if (
    !call ||
    !ts.isIdentifier(access.expression) ||
    ambientDocumentSymbol(access.expression, checker) === undefined ||
    !memberIsLibraryOwned(access, "Document", checker) ||
    !resolvedCallIsLibraryOwned(call, "createElement", "Document", checker) ||
    !isExactlyString(call.arguments[0]!, checker) ||
    exactDomClassName(call, checker) !== "HTMLElement"
  ) {
    return undefined;
  }
  const operation = Object.freeze({
    kind: "member-call" as const,
    importName: "Document_createElement" as const,
    call,
    access,
    receiverClass: "Document" as const,
    resultClass: "HTMLElement" as const,
    argumentBoundaries: Object.freeze(["native-string"] as const),
  });
  return [[access, call], operation];
}

function bodyOperation(access: ts.PropertyAccessExpression, checker: ts.TypeChecker): DomRegistration | undefined {
  if (
    !ts.isIdentifier(access.expression) ||
    ambientDocumentSymbol(access.expression, checker) === undefined ||
    !memberIsLibraryOwned(access, "Document", checker) ||
    exactDomClassName(access, checker) !== "HTMLElement"
  ) {
    return undefined;
  }
  const operation = Object.freeze({
    kind: "member-get" as const,
    importName: "Document_get_body" as const,
    access,
    receiverClass: "Document" as const,
    resultClass: "HTMLElement" as const,
  });
  return [[access], operation];
}

function styleOperation(access: ts.PropertyAccessExpression, checker: ts.TypeChecker): DomRegistration | undefined {
  // The style declaration never escapes: its one consumer is a certified setter.
  const consumer = access.parent;
  if (
    !memberIsLibraryOwned(access, "ElementCSSInlineStyle", checker) ||
    exactDomClassName(access, checker) !== "CSSStyleDeclaration" ||
    !ts.isPropertyAccessExpression(consumer) ||
    consumer.expression !== access ||
    memberRow(consumer, "CSSStyleDeclaration")?.action !== "set"
  ) {
    return undefined;
  }
  const operation = Object.freeze({
    kind: "member-get" as const,
    importName: "HTMLElement_get_style" as const,
    access,
    receiverClass: "HTMLElement" as const,
    resultClass: "CSSStyleDeclaration" as const,
  });
  return [[access], operation];
}

/** Every string setter of the table: one arm, the row supplies the import and the defining interface. */
function setterOperation(
  access: ts.PropertyAccessExpression,
  row: Extract<DomCapabilityOp, { readonly action: "set" }>,
  receiverClass: "HTMLElement" | "CSSStyleDeclaration",
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const assignment = exactAssignment(access);
  if (
    !assignment ||
    !memberIsLibraryOwned(access, row.className, checker) ||
    !isExactlyString(assignment.right, checker)
  ) {
    return undefined;
  }
  const operation = Object.freeze({
    kind: "member-set" as const,
    importName: row.importName,
    assignment,
    access,
    receiverClass,
    valueBoundary: "native-string" as const,
  });
  return [[access, assignment], operation];
}

function addEventListenerOperation(
  access: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const call = fixedCall(access, 2);
  const callback = call?.arguments[1];
  const declarationParent = call ? checker.getResolvedSignature(call)?.getDeclaration()?.parent : undefined;
  const owner =
    declarationParent &&
    (ts.isInterfaceDeclaration(declarationParent) || ts.isClassDeclaration(declarationParent)) &&
    declarationParent.name?.text === "EventTarget"
      ? "EventTarget"
      : "HTMLElement";
  if (
    !call ||
    !memberIsLibraryOwned(access, owner, checker) ||
    !resolvedCallIsLibraryOwned(call, "addEventListener", owner, checker) ||
    !isExactlyString(call.arguments[0]!, checker) ||
    !callback ||
    !ts.isArrowFunction(callback)
  ) {
    return undefined;
  }
  const operation = Object.freeze({
    kind: "member-call" as const,
    importName: "HTMLElement_addEventListener" as const,
    call,
    access,
    receiverClass: "HTMLElement" as const,
    resultClass: null,
    argumentBoundaries: Object.freeze(["native-string", "native-callback-zero-void", "nullish"] as const),
  });
  return [[access, call], operation];
}

function appendChildOperation(
  access: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const call = fixedCall(access, 1);
  if (
    !call ||
    !memberIsLibraryOwned(access, "Node", checker) ||
    !resolvedCallIsLibraryOwned(call, "appendChild", "Node", checker) ||
    exactDomClassName(call.arguments[0]!, checker) !== "HTMLElement" ||
    exactDomClassName(call, checker) !== "HTMLElement"
  ) {
    return undefined;
  }
  const operation = Object.freeze({
    kind: "member-call" as const,
    importName: "Node_appendChild" as const,
    call,
    access,
    receiverClass: "HTMLElement" as const,
    resultClass: "HTMLElement" as const,
    argumentBoundaries: Object.freeze(["dom-handle"] as const),
  });
  return [[access, call], operation];
}

/** Certify a member access on a DOM handle; undefined rejects the whole plan. */
function memberOperation(
  access: ts.PropertyAccessExpression,
  receiverClass: IrStandaloneDomClassName,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  if (access.questionDotToken || !ts.isIdentifier(access.name)) return undefined;
  const row = memberRow(access, receiverClass);
  if (!row) return undefined;
  switch (row.importName) {
    case "Document_createElement":
      return createElementOperation(access, checker);
    case "Document_get_body":
      return bodyOperation(access, checker);
    case "HTMLElement_get_style":
      return styleOperation(access, checker);
    case "Element_set_innerHTML":
    case "Element_set_textContent":
    case "CSSStyleDeclaration_set_cssText":
    case "CSSStyleDeclaration_set_background":
      // The setter rows' interfaces (`Element`, `CSSStyleDeclaration`) are of these two families.
      return setterOperation(access, row, receiverClass as "HTMLElement" | "CSSStyleDeclaration", checker);
    case "HTMLElement_addEventListener":
      return addEventListenerOperation(access, checker);
    case "Node_appendChild":
      return appendChildOperation(access, checker);
  }
}

/** The ambient `document`, certified only as the receiver of a registered Document operation. */
function documentOperation(
  identifier: ts.Identifier,
  operations: WeakMap<ts.Node, IrStandaloneDomOperation>,
): DomRegistration | undefined {
  const parent = identifier.parent;
  const member =
    ts.isPropertyAccessExpression(parent) && parent.expression === identifier ? operations.get(parent) : undefined;
  if (member?.importName !== "Document_createElement" && member?.importName !== "Document_get_body") return undefined;
  const operation = Object.freeze({
    kind: "global-get" as const,
    importName: "global_document" as const,
    identifier,
    resultClass: "Document" as const,
  });
  return [[identifier], operation];
}

interface DomOperationCensus {
  readonly operations: WeakMap<ts.Node, IrStandaloneDomOperation>;
  readonly owners: ReadonlySet<ts.FunctionDeclaration>;
  readonly imports: ReadonlySet<DomCapabilityImportName>;
}

/**
 * Certify every DOM use of the program. One unsupported use (including
 * `querySelector` or a computed member) makes the census unavailable, so
 * selection cannot claim only a convenient fragment of the component.
 */
function certifyDomOperations(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
): DomOperationCensus | undefined {
  const planned = new Set(sourceFiles);
  const operations = new WeakMap<ts.Node, IrStandaloneDomOperation>();
  const owners = new Set<ts.FunctionDeclaration>();
  const imports = new Set<DomCapabilityImportName>();
  let invalid = false;

  const register = (registration: DomRegistration | undefined): void => {
    const owner = registration && containingTopLevelFunction(registration[0][0]!);
    if (!registration || !owner || !planned.has(owner.getSourceFile())) {
      invalid = true;
      return;
    }
    const [nodes, operation] = registration;
    for (const node of nodes) operations.set(node, operation);
    owners.add(owner);
    imports.add(operation.importName);
  };

  const visit = (node: ts.Node): void => {
    if (invalid) return;
    // An optional-host guard does not request the standalone DOM provider.
    // `typeof document !== "undefined"` is false in a host-free realm, so the
    // guarded body is unreachable and must not mint DOM capability imports.
    if (ts.isIfStatement(node) && conditionRequiresDocumentPresence(node.expression)) {
      if (node.elseStatement) visit(node.elseStatement);
      return;
    }
    // Computed DOM members are outside the provider ABI even when the key is
    // a constant string.
    if (
      ts.isElementAccessExpression(node) &&
      (exactDomClassName(node.expression, checker) !== undefined || exactDomClassName(node, checker) !== undefined)
    ) {
      invalid = true;
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const receiverClass = exactDomClassName(node.expression, checker);
      // A DOM handle from an unregistered producer such as `window.document`
      // rejects; source-local calls and identifiers are checked at their
      // eventual registered member use instead.
      if (receiverClass !== undefined) register(memberOperation(node, receiverClass, checker));
      else if (exactDomClassName(node, checker) !== undefined) invalid = true;
      if (invalid) return;
    }
    if (ts.isIdentifier(node) && ambientDocumentSymbol(node, checker) !== undefined) {
      register(documentOperation(node, operations));
      if (invalid) return;
    }
    forEachChild(node, visit);
  };

  try {
    for (const sourceFile of sourceFiles) visit(sourceFile);
  } catch {
    return undefined;
  }
  return invalid ? undefined : { operations, owners, imports };
}

/** All of dom@1, plus either none or all of dom-interaction@1; undefined otherwise. */
function collectedDomInteractionMode(census: DomOperationCensus): boolean | undefined {
  const { imports } = census;
  const hasBase = DOM_CAPABILITY_IMPORT_NAMES.every((name) => imports.has(name));
  const interactionCount = DOM_INTERACTION_IMPORT_NAMES.filter((name) => imports.has(name)).length;
  const interaction = interactionCount === DOM_INTERACTION_IMPORT_NAMES.length;
  const expectedCount = DOM_CAPABILITY_IMPORT_NAMES.length + (interaction ? DOM_INTERACTION_IMPORT_NAMES.length : 0);
  return census.owners.size === 0 ||
    !hasBase ||
    (interactionCount !== 0 && !interaction) ||
    imports.size !== expectedCount
    ? undefined
    : interaction;
}

/**
 * #4577 publishes an interaction source as one atomic component, and its
 * callback dispatcher census walks top-level function bodies only. A source
 * with any other terminal (a class member, a nested declaration) or a
 * bodiless declaration is outside that closed component.
 */
function interactionComponentIsClosed(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]): boolean {
  const inventory = buildIrUnitInventory(sourceFiles, { entrySource: sourceFiles[0]!, checker });
  return sourceFiles.every((sourceFile) => {
    const terminals = terminalIrUnitsForSource(inventory, sourceFile);
    const functions = terminals.filter(({ observedKind }) => observedKind === "function").length;
    return (
      terminals.every(({ observedKind }) => observedKind !== "class-member") &&
      functions === sourceFile.statements.filter(ts.isFunctionDeclaration).length
    );
  });
}

// ── Module storage provenance ───────────────────────────────────────────────

function targetSymbol(identifier: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(identifier);
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The only declaration of an identifier's (alias-resolved) symbol. */
function soleDeclaration(identifier: ts.Identifier, checker: ts.TypeChecker): ts.Declaration | undefined {
  const symbol = targetSymbol(identifier, checker);
  return symbol?.declarations?.length === 1 && symbol.valueDeclaration === symbol.declarations[0]
    ? symbol.valueDeclaration
    : undefined;
}

/** A read the plan hands to a certified operation: its receiver, or a `dom-handle` argument. */
function consumesDomHandle(
  identifier: ts.Identifier,
  className: IrStandaloneDomClassName,
  operations: WeakMap<ts.Node, IrStandaloneDomOperation>,
): boolean {
  const parent = identifier.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === identifier) {
    const operation = operations.get(parent);
    return operation !== undefined && operation.kind !== "global-get" && operation.receiverClass === className;
  }
  if (!ts.isCallExpression(parent)) return false;
  const operation = operations.get(parent);
  const index = parent.arguments.indexOf(identifier as ts.Expression);
  return index >= 0 && operation?.kind === "member-call" && operation.argumentBoundaries[index] === "dom-handle";
}

function operationResultClass(
  expr: ts.Expression,
  operations: WeakMap<ts.Node, IrStandaloneDomOperation>,
): IrStandaloneDomClassName | undefined {
  const operation = operations.get(expr);
  return operation?.kind === "member-call" || operation?.kind === "member-get"
    ? (operation.resultClass ?? undefined)
    : undefined;
}

/**
 * A factory returns one fresh handle: its body has no nested function, one
 * `const` local initialized by a certified operation, and one `return` of that
 * local, which is otherwise only handed to certified operations.
 */
function factoryResultClass(
  owner: ts.FunctionDeclaration,
  census: DomOperationCensus,
  checker: ts.TypeChecker,
): IrStandaloneDomClassName | undefined {
  const declared = owner.type && domHandleFamily(checker.getTypeFromTypeNode(owner.type), checker);
  if (!owner.body || declared === undefined) return undefined;
  const produced: ts.VariableDeclaration[] = [];
  const returns: ts.ReturnStatement[] = [];
  let closed = true;
  const inspect = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) closed = false;
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      operationResultClass(node.initializer, census.operations) === declared
    ) {
      produced.push(node);
    }
    if (ts.isReturnStatement(node)) returns.push(node);
    if (closed) forEachChild(node, inspect);
  };
  forEachChild(owner.body, inspect);
  const local = produced.length === 1 ? produced[0]! : undefined;
  const returned = returns.length === 1 ? returns[0]!.expression : undefined;
  if (
    !closed ||
    !local ||
    !ts.isIdentifier(local.name) ||
    !ts.isVariableDeclarationList(local.parent) ||
    (local.parent.flags & ts.NodeFlags.Const) === 0 ||
    !returned ||
    !ts.isIdentifier(returned) ||
    soleDeclaration(returned, checker) !== local
  ) {
    return undefined;
  }
  const inspectUses = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      node !== local.name &&
      node !== returned &&
      checker.getSymbolAtLocation(node)?.valueDeclaration === local &&
      !consumesDomHandle(node, declared, census.operations)
    ) {
      closed = false;
    }
    if (closed) forEachChild(node, inspectUses);
  };
  inspectUses(owner.body);
  return closed ? declared : undefined;
}

function isNullLiteral(node: ts.Node): boolean {
  return node.kind === ts.SyntaxKind.NullKeyword;
}

/** The handle family of a slot spelled `let x: <lib DOM handle> | null = null` at top level. */
function nullableHandleFamily(
  declaration: ts.VariableDeclaration,
  checker: ts.TypeChecker,
): IrStandaloneDomClassName | undefined {
  const type = declaration.type;
  if (!type || !ts.isUnionTypeNode(type) || type.types.length !== 2) return undefined;
  const handle = type.types.find((member) => !ts.isLiteralTypeNode(member) || !isNullLiteral(member.literal));
  const hasNull = type.types.some((member) => ts.isLiteralTypeNode(member) && isNullLiteral(member.literal));
  return hasNull && handle && ts.isTypeReferenceNode(handle)
    ? domHandleFamily(checker.getTypeFromTypeNode(handle), checker)
    : undefined;
}

function isExactSlotDeclaration(declaration: ts.VariableDeclaration, checker: ts.TypeChecker): boolean {
  const list = declaration.parent;
  return (
    ts.isIdentifier(declaration.name) &&
    declaration.initializer !== undefined &&
    isNullLiteral(declaration.initializer) &&
    (list.flags & ts.NodeFlags.Let) !== 0 &&
    ts.isVariableStatement(list.parent) &&
    ts.isSourceFile(list.parent.parent) &&
    soleDeclaration(declaration.name, checker) === declaration
  );
}

function isStrictNullComparison(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
    ((parent.left === identifier && isNullLiteral(parent.right)) ||
      (parent.right === identifier && isNullLiteral(parent.left)))
  );
}

/**
 * Certify every nullable DOM module slot of the program by provenance. A slot
 * holds `null` or certified producer results (at least one), and each other
 * use is a strict null comparison or a hand-off to a certified operation. One
 * slot outside that census makes the plan unavailable.
 */
function certifyDomModuleSlots(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  census: DomOperationCensus,
): Pick<IrStandaloneDomCapabilityPlan, "moduleBinding"> | undefined {
  const factories = new Map<ts.Declaration, IrStandaloneDomClassName>();
  for (const owner of census.owners) {
    const className = factoryResultClass(owner, census, checker);
    if (className !== undefined) factories.set(owner, className);
  }
  const producerResultClass = (value: ts.Expression): IrStandaloneDomClassName | undefined => {
    const direct = operationResultClass(value, census.operations);
    if (direct !== undefined || !ts.isCallExpression(value) || !isPlainCall(value)) return direct;
    const factory = ts.isIdentifier(value.expression) ? soleDeclaration(value.expression, checker) : undefined;
    return factory && checker.getResolvedSignature(value)?.getDeclaration() === factory
      ? factories.get(factory)
      : undefined;
  };

  const slots = new Map<ts.VariableDeclaration, IrStandaloneDomClassName>();
  for (const sourceFile of sourceFiles) {
    for (const statement of sourceFile.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const className = nullableHandleFamily(declaration, checker);
        if (className === undefined) continue;
        if (!isExactSlotDeclaration(declaration, checker)) return undefined;
        slots.set(declaration, className);
      }
    }
  }

  const produced = new Set<ts.VariableDeclaration>();
  const useIsCertified = (identifier: ts.Identifier, slot: ts.VariableDeclaration): boolean => {
    const className = slots.get(slot)!;
    const parent = identifier.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === identifier &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      if (isNullLiteral(parent.right)) return true;
      if (producerResultClass(parent.right) !== className) return false;
      produced.add(slot);
      return true;
    }
    return isStrictNullComparison(identifier) || consumesDomHandle(identifier, className, census.operations);
  };
  let closed = true;
  const inspect = (node: ts.Node): void => {
    if (!closed) return;
    const slot = ts.isIdentifier(node) ? soleDeclaration(node, checker) : undefined;
    if (slot && ts.isVariableDeclaration(slot) && slots.has(slot) && node !== slot.name) {
      closed = useIsCertified(node as ts.Identifier, slot);
    }
    forEachChild(node, inspect);
  };
  for (const sourceFile of sourceFiles) inspect(sourceFile);
  if (!closed || produced.size !== slots.size) return undefined;

  return {
    moduleBinding(declaration, writeValue) {
      const className = slots.get(declaration);
      if (className === undefined) return undefined;
      const certified =
        writeValue === undefined || isNullLiteral(writeValue) || producerResultClass(writeValue) === className;
      return certified ? DOM_HANDLE_KINDS[className] : undefined;
    },
  };
}

/**
 * Build the all-or-nothing DOM plan for one program. The ordinary pipeline
 * passes its one source; `sourceFiles[0]` is the entry.
 */
export function certifyIrStandaloneDomProgram(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
): IrStandaloneDomCapabilityPlan | undefined {
  const census = certifyDomOperations(checker, sourceFiles);
  const requiresInteraction = census ? collectedDomInteractionMode(census) : undefined;
  if (census === undefined || requiresInteraction === undefined) return undefined;
  if (requiresInteraction && !interactionComponentIsClosed(checker, sourceFiles)) return undefined;
  const slots = certifyDomModuleSlots(checker, sourceFiles, census);
  if (!slots) return undefined;
  const planned = new Set(sourceFiles);
  return Object.freeze({
    sourceFiles: Object.freeze([...sourceFiles]),
    imports: census.imports,
    requiresInteraction,
    operation(node: ts.Node): IrStandaloneDomOperation | undefined {
      return planned.has(node.getSourceFile()) ? census.operations.get(node) : undefined;
    },
    handleType: (type: ts.Type) => domHandleType(type, checker),
    moduleBinding: slots.moduleBinding,
  });
}
