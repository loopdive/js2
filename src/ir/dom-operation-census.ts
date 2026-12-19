// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 — the operation census of the standalone DOM capability: every DOM use
// of a program resolves to one row of the #8156 table (`action`, `member`,
// receiver family), or the census is unavailable. The row supplies the import
// name and the lib interfaces that declare the member; the arms below check
// only the source shape each action needs.

import { ts, forEachChild } from "../ts-api.js";
import {
  DOM_CAPABILITY_IMPORT_NAMES,
  DOM_CAPABILITY_OPS,
  DOM_INTERACTION_IMPORT_NAMES,
  type DomCapabilityActionImportName,
  type DomCapabilityImportName,
  type DomCapabilityOp,
} from "../shared/contracts/dom-capability-ops.js";
import {
  ambientDocumentSymbol,
  declarationsAreLibraryOwned,
  declaringInterfaceName,
  exactDomFamily,
  isLibraryDeclaration,
  libInterfaceFamily,
  type IrStandaloneDomFamily,
} from "./dom-handle-family.js";

/** How the provider receives one source argument; `nullish` is the omitted options slot. */
type DomArgumentBoundary = "native-string" | "dom-handle" | "native-callback-zero-void" | "nullish";

export type IrStandaloneDomOperation =
  | {
      readonly kind: "global-get";
      readonly importName: DomCapabilityActionImportName<"global">;
      readonly identifier: ts.Identifier;
      readonly resultFamily: "Document";
    }
  | {
      readonly kind: "member-get";
      readonly importName: DomCapabilityActionImportName<"get">;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverFamily: IrStandaloneDomFamily;
      readonly resultFamily: IrStandaloneDomFamily;
    }
  | {
      readonly kind: "member-set";
      readonly importName: DomCapabilityActionImportName<"set">;
      readonly assignment: ts.BinaryExpression;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverFamily: IrStandaloneDomFamily;
      /** This exact provider projects a native `$AnyString` at the boundary. */
      readonly valueBoundary: "native-string";
    }
  | {
      readonly kind: "member-call";
      readonly importName: DomCapabilityActionImportName<"method">;
      readonly call: ts.CallExpression;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverFamily: IrStandaloneDomFamily;
      readonly resultFamily: IrStandaloneDomFamily | null;
      readonly argumentBoundaries: readonly DomArgumentBoundary[];
    };

/**
 * The argument ABI of each method row, which the table does not carry. The
 * mapped type makes a new method row add its entry here.
 */
const METHOD_ARGUMENTS: {
  readonly [N in DomCapabilityActionImportName<"method">]: readonly DomArgumentBoundary[];
} = Object.freeze({
  Document_createElement: Object.freeze(["native-string"] as const),
  Node_appendChild: Object.freeze(["dom-handle"] as const),
  HTMLElement_addEventListener: Object.freeze(["native-string", "native-callback-zero-void", "nullish"] as const),
});

type DomMemberOp = Exclude<DomCapabilityOp, { readonly action: "global" }>;
type DomMemberOpOf<A extends DomMemberOp["action"]> = Extract<DomMemberOp, { readonly action: A }>;

const DOCUMENT_GLOBAL = DOM_CAPABILITY_OPS.find(
  (op): op is Extract<DomCapabilityOp, { readonly action: "global" }> => op.action === "global",
)!;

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

function isDeclaredByRow(declaration: ts.Node, row: DomMemberOp): boolean {
  const owner = declaringInterfaceName(declaration);
  return owner !== undefined && (row.declaredBy as readonly string[]).includes(owner);
}

function memberIsDeclaredByRow(
  access: ts.PropertyAccessExpression,
  row: DomMemberOp,
  checker: ts.TypeChecker,
): boolean {
  const symbol = checker.getSymbolAtLocation(access.name);
  return (
    declarationsAreLibraryOwned(symbol) &&
    symbol!.declarations!.every((declaration) => isDeclaredByRow(declaration, row))
  );
}

function resolvedCallIsDeclaredByRow(call: ts.CallExpression, row: DomMemberOp, checker: ts.TypeChecker): boolean {
  const declaration = checker.getResolvedSignature(call)?.getDeclaration();
  if (!declaration || !isLibraryDeclaration(declaration)) return false;
  const name = "name" in declaration ? declaration.name : undefined;
  return !!name && ts.isIdentifier(name) && name.text === row.member && isDeclaredByRow(declaration, row);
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
export function isPlainCall(call: ts.CallExpression): boolean {
  return !call.questionDotToken && (call.typeArguments?.length ?? 0) === 0 && !call.arguments.some(ts.isSpreadElement);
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

/** The table row a member access spells: its syntactic action, member and receiver family. */
function memberRow(
  access: ts.PropertyAccessExpression,
  receiverFamily: IrStandaloneDomFamily,
): DomMemberOp | undefined {
  const action = exactCall(access) ? "method" : exactAssignment(access) ? "set" : "get";
  return DOM_CAPABILITY_OPS.find(
    (op): op is DomMemberOp =>
      op.action !== "global" &&
      op.action === action &&
      op.member === access.name.text &&
      libInterfaceFamily(op.className) === receiverFamily,
  );
}

/** The nodes one operation is keyed on, and the operation. */
type DomRegistration = readonly [nodes: readonly ts.Node[], operation: IrStandaloneDomOperation];

/** A style declaration never escapes: its one consumer is a setter of the table. */
function feedsSetter(access: ts.PropertyAccessExpression): boolean {
  const consumer = access.parent;
  return (
    ts.isPropertyAccessExpression(consumer) &&
    consumer.expression === access &&
    memberRow(consumer, "CSSStyleDeclaration")?.action === "set"
  );
}

function getterOperation(
  access: ts.PropertyAccessExpression,
  row: DomMemberOpOf<"get">,
  receiverFamily: IrStandaloneDomFamily,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const resultFamily = exactDomFamily(access, checker);
  if (resultFamily === undefined || (resultFamily === "CSSStyleDeclaration" && !feedsSetter(access))) return undefined;
  return [
    [access],
    Object.freeze({ kind: "member-get" as const, importName: row.importName, access, receiverFamily, resultFamily }),
  ];
}

function setterOperation(
  access: ts.PropertyAccessExpression,
  row: DomMemberOpOf<"set">,
  receiverFamily: IrStandaloneDomFamily,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const assignment = exactAssignment(access)!;
  if (!isExactlyString(assignment.right, checker)) return undefined;
  const operation = Object.freeze({
    kind: "member-set" as const,
    importName: row.importName,
    assignment,
    access,
    receiverFamily,
    valueBoundary: "native-string" as const,
  });
  return [[access, assignment], operation];
}

function argumentFits(
  argument: ts.Expression | undefined,
  boundary: DomArgumentBoundary,
  checker: ts.TypeChecker,
): boolean {
  switch (boundary) {
    case "native-string":
      return isExactlyString(argument!, checker);
    case "dom-handle":
      return exactDomFamily(argument!, checker) === "HTMLElement";
    case "native-callback-zero-void":
      return ts.isArrowFunction(argument!);
    case "nullish":
      // The call's arity excludes the options slot, so it is always omitted.
      return true;
  }
}

function methodOperation(
  access: ts.PropertyAccessExpression,
  row: DomMemberOpOf<"method">,
  receiverFamily: IrStandaloneDomFamily,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const argumentBoundaries = METHOD_ARGUMENTS[row.importName];
  const call = exactCall(access)!;
  if (
    !isPlainCall(call) ||
    call.arguments.length !== argumentBoundaries.filter((boundary) => boundary !== "nullish").length ||
    !resolvedCallIsDeclaredByRow(call, row, checker) ||
    !argumentBoundaries.every((boundary, index) => argumentFits(call.arguments[index], boundary, checker))
  ) {
    return undefined;
  }
  const resultFamily = row.results.length === 0 ? null : exactDomFamily(call, checker);
  if (resultFamily === undefined) return undefined;
  const operation = Object.freeze({
    kind: "member-call" as const,
    importName: row.importName,
    call,
    access,
    receiverFamily,
    resultFamily,
    argumentBoundaries,
  });
  return [[access, call], operation];
}

/** Certify a member access on a DOM handle; undefined rejects the whole plan. */
function memberOperation(
  access: ts.PropertyAccessExpression,
  receiverFamily: IrStandaloneDomFamily,
  checker: ts.TypeChecker,
): DomRegistration | undefined {
  const row = access.questionDotToken ? undefined : memberRow(access, receiverFamily);
  // The only Document handle is the ambient `document`: no slot, parameter or local holds one.
  const receiver = access.expression;
  if (
    !row ||
    !memberIsDeclaredByRow(access, row, checker) ||
    (receiverFamily === "Document" && !(ts.isIdentifier(receiver) && ambientDocumentSymbol(receiver, checker)))
  ) {
    return undefined;
  }
  switch (row.action) {
    case "get":
      return getterOperation(access, row, receiverFamily, checker);
    case "set":
      return setterOperation(access, row, receiverFamily, checker);
    case "method":
      return methodOperation(access, row, receiverFamily, checker);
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
  if (member === undefined || member.kind === "global-get" || member.receiverFamily !== "Document") return undefined;
  const operation = Object.freeze({
    kind: "global-get" as const,
    importName: DOCUMENT_GLOBAL.importName,
    identifier,
    resultFamily: "Document" as const,
  });
  return [[identifier], operation];
}

export interface DomOperationCensus {
  readonly operations: WeakMap<ts.Node, IrStandaloneDomOperation>;
  readonly owners: ReadonlySet<ts.FunctionDeclaration>;
  readonly imports: ReadonlySet<DomCapabilityImportName>;
}

/**
 * Certify every DOM use of the program. One unsupported use (including
 * `querySelector` or a computed member) makes the census unavailable, so
 * selection cannot claim only a convenient fragment of the component.
 */
export function certifyDomOperations(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
): DomOperationCensus | undefined {
  const operations = new WeakMap<ts.Node, IrStandaloneDomOperation>();
  const owners = new Set<ts.FunctionDeclaration>();
  const imports = new Set<DomCapabilityImportName>();
  let invalid = false;

  const register = (registration: DomRegistration | undefined): void => {
    const owner = registration && containingTopLevelFunction(registration[0][0]!);
    if (!registration || !owner) {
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
      (exactDomFamily(node.expression, checker) !== undefined || exactDomFamily(node, checker) !== undefined)
    ) {
      invalid = true;
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const receiverFamily = exactDomFamily(node.expression, checker);
      // A DOM handle from an unregistered producer such as `window.document`
      // rejects; source-local calls and identifiers are checked at their
      // eventual registered member use instead.
      if (receiverFamily !== undefined) register(memberOperation(node, receiverFamily, checker));
      else if (exactDomFamily(node, checker) !== undefined) invalid = true;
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
export function collectedDomInteractionMode(census: DomOperationCensus): boolean | undefined {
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

/** A read the plan hands to a certified operation: its receiver, or a `dom-handle` argument. */
export function consumesDomHandle(
  identifier: ts.Identifier,
  family: IrStandaloneDomFamily,
  operations: WeakMap<ts.Node, IrStandaloneDomOperation>,
): boolean {
  const parent = identifier.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === identifier) {
    const operation = operations.get(parent);
    return operation !== undefined && operation.kind !== "global-get" && operation.receiverFamily === family;
  }
  if (!ts.isCallExpression(parent)) return false;
  const operation = operations.get(parent);
  const index = parent.arguments.indexOf(identifier as ts.Expression);
  return index >= 0 && operation?.kind === "member-call" && operation.argumentBoundaries[index] === "dom-handle";
}

/** The family a certified getter or method call produces. */
export function operationResultFamily(
  expr: ts.Expression,
  operations: WeakMap<ts.Node, IrStandaloneDomOperation>,
): IrStandaloneDomFamily | undefined {
  const operation = operations.get(expr);
  return operation?.kind === "member-call" || operation?.kind === "member-get"
    ? (operation.resultFamily ?? undefined)
    : undefined;
}
