// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7833) The signature a function export of a Prepared program presents a source declaration in: each parameter a
 * required number or Boolean, the result a number, a Boolean, nothing, or (asynchronously) a Promise of one. The
 * presentation captures it, and the carrier-export projection asks whether a declaration has one
 * (`exportsAsValue`): an export of a declaration without it is the declaration's function value.
 */
import { ts } from "./typescript.js";

/** A source type a primitive slot holds: a number, a Boolean, or (as a result) nothing. */
export type PrimitiveKind = "number" | "boolean" | "void";

export function primitiveKind(type: ts.Type): PrimitiveKind | undefined {
  if ((type.flags & ts.TypeFlags.NumberLike) !== 0) return "number";
  if ((type.flags & ts.TypeFlags.BooleanLike) !== 0) return "boolean";
  // A function without a `return` answers `undefined` where the checker reads JavaScript.
  if ((type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) !== 0) return "void";
  return undefined;
}

/** The fulfillment type of the ambient `Promise<T>`; neither a source class nor a structural thenable is one. */
function promiseFulfillment(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  const ambient = checker.resolveName("Promise", undefined, ts.SymbolFlags.Type, false);
  if (!ambient?.declarations?.length || !ambient.declarations.every((row) => row.getSourceFile().isDeclarationFile))
    return undefined;
  if ((type.flags & ts.TypeFlags.Object) === 0 || type.getSymbol() !== ambient) return undefined;
  const args = checker.getTypeArguments(type as ts.TypeReference);
  return args.length === 1 ? args[0] : undefined;
}

export interface PrimitiveSignature {
  readonly params: readonly ("number" | "boolean")[];
  /** A Promise result is presented asynchronously: its fulfillment is `fulfillment`. */
  readonly result: "number" | "boolean" | "void" | "promise";
  readonly fulfillment?: PrimitiveKind;
  readonly synchronous: boolean;
}

/** The declaration's primitive signature, if it has one: a generator's result is never primitive. */
export function primitiveSignature(
  checker: ts.TypeChecker,
  declaration: ts.FunctionDeclaration,
): PrimitiveSignature | undefined {
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature || declaration.asteriskToken) return undefined;
  const params: ("number" | "boolean")[] = [];
  for (const param of declaration.parameters) {
    const kind = primitiveKind(checker.getTypeAtLocation(param));
    const required = !param.questionToken && !param.dotDotDotToken && !param.initializer;
    if (required && (kind === "number" || kind === "boolean")) params.push(kind);
    else return undefined;
  }
  const returnType = checker.getReturnTypeOfSignature(signature);
  const fulfillmentType = promiseFulfillment(checker, returnType);
  const fulfillment = fulfillmentType && primitiveKind(fulfillmentType);
  const result = fulfillment ? "promise" : primitiveKind(returnType);
  const synchronous = !declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword);
  if (!result || (!synchronous && result !== "promise")) return undefined;
  return { params, result, ...(fulfillment ? { fulfillment } : {}), synchronous };
}
