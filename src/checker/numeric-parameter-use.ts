// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#1121 / #8932) Does a function's body say that a parameter without a type is a number? Asked by the codegen for the
 * ABI of a function that nothing calls, and by the value bridge for an exported function that JavaScript calls.
 */
import { forEachChild, ts } from "../ts-api.js";
import type { TypeOracle } from "./oracle.js";

const NUMERIC_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

const COMPARISONS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

const EQUALITIES: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

export interface NumericUseOptions {
  /** Functions known to return a number: passing the parameter on to a numeric parameter of one counts. */
  readonly isNumericFunction?: (name: string) => boolean;
  /**
   * The caller may pass anything. Only a use that converts to a number counts (`+` also joins strings, a comparison
   * also orders them), and a use that would tell the converted value from the original one rules a number out.
   */
  readonly anyValue?: boolean;
}

function isReferenceTo(oracle: TypeOracle, expression: ts.Expression, parameter: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(expression) && oracle.valueDeclarationOf(expression) === parameter;
}

/** A nested function has its own parameters, and what it captures is not tracked. */
function isNestedFunction(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isAccessor(node) ||
    ts.isConstructorDeclaration(node)
  );
}

/** Is the parameter an operand that has to be a number? `+` next to a string literal never is. */
function isNumericOperand(
  oracle: TypeOracle,
  node: ts.BinaryExpression,
  parameter: ts.ParameterDeclaration,
  anyValue: boolean,
): boolean {
  const operator = node.operatorToken.kind;
  if (!NUMERIC_OPERATORS.has(operator)) return false;
  const counts = (operand: ts.Expression, other: ts.Expression): boolean => {
    if (!isReferenceTo(oracle, operand, parameter)) return false;
    if (operator === ts.SyntaxKind.PlusToken) return !anyValue && !ts.isStringLiteral(other);
    return !anyValue || !COMPARISONS.has(operator) || oracle.staticJsTypeOf(other) === "number";
  };
  return counts(node.left, node.right) || counts(node.right, node.left);
}

/** Does the body itself, not a nested function, use the parameter as a number? */
function hasDirectNumericUse(
  oracle: TypeOracle,
  owner: ts.FunctionLikeDeclaration,
  parameterIndex: number,
  anyValue: boolean,
): boolean {
  const parameter = owner.parameters[parameterIndex];
  if (!owner.body || !parameter || !ts.isIdentifier(parameter.name)) return false;
  const visit = (node: ts.Node): boolean => {
    if (isNestedFunction(node)) return false;
    if (ts.isBinaryExpression(node) && isNumericOperand(oracle, node, parameter, anyValue)) return true;
    return forEachChild(node, visit) === true;
  };
  return forEachChild(owner.body, visit) === true;
}

/** Does `node` read something of the parameter that a conversion to a number would change? */
function needsOriginalValue(oracle: TypeOracle, node: ts.Node, parameter: ts.ParameterDeclaration): boolean {
  const is = (expression: ts.Expression): boolean => isReferenceTo(oracle, expression, parameter);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)) {
    return is(node.expression);
  }
  if (ts.isTemplateSpan(node) || ts.isSpreadElement(node) || ts.isForOfStatement(node)) return is(node.expression);
  if (!ts.isBinaryExpression(node)) return false;
  const operator = node.operatorToken.kind;
  if (operator === ts.SyntaxKind.InKeyword || operator === ts.SyntaxKind.InstanceOfKeyword) {
    return is(node.left) || is(node.right);
  }
  const differs = (operand: ts.Expression, other: ts.Expression): boolean =>
    is(operand) && oracle.staticJsTypeOf(other) !== "number";
  return EQUALITIES.has(operator) && (differs(node.left, node.right) || differs(node.right, node.left));
}

/**
 * #1121: Fallback param-type inference from body usage. Used ONLY when
 * `inferParamTypeFromCallSites` finds **zero** call sites (e.g. an exported
 * entrypoint that is only called from JS host) — the caller gates this on
 * `!sawCallSite` (#3471). It must NOT run when the function is called
 * internally with `any`/polymorphic args: seeing a single numeric use of the
 * param (`1 / a`) here is NOT proof the param is always a number at runtime.
 * A polymorphic helper (e.g. test262's `isSameValue(a, b)`, which does
 * `1 / a` but is also called with strings/objects) would be narrowed to f64,
 * coercing every non-number arg to `NaN` at the call boundary — silently
 * corrupting comparisons like `a !== a`. So this fallback is sound only for
 * the truly-uncalled case where the body is the sole signal.
 *
 * Recognises three numeric-flow patterns:
 *  1. `param` passed as an argument to a function whose return is in
 *     `isNumericFunction` (the recursive numeric kernels detected
 *     by inferNumericReturnTypes).
 *  2. `param` used as an operand of a numeric binary operator
 *     (+, -, *, /, %, **, |, &, ^, <<, >>, >>>, ToInt32 coercion).
 *  3. `param` used as a numeric loop bound / comparison operand
 *     (<, <=, >, >=).
 *
 * Returns false if none of those patterns are found, leaving the param
 * unchanged. This is intentionally conservative — the call-site path
 * is still preferred when it has information.
 */
export function bodyUsesParameterAsNumber(
  oracle: TypeOracle,
  decl: ts.FunctionLikeDeclaration,
  paramIndex: number,
  { isNumericFunction, anyValue = false }: NumericUseOptions,
): boolean {
  if (!decl.body) return false;
  const param = decl.parameters[paramIndex];
  if (!param || !ts.isIdentifier(param.name)) return false;

  let numericUse = false;
  let needsOriginal = false;
  function visit(node: ts.Node): void {
    if (needsOriginal || isNestedFunction(node)) return;

    // (1) Param forwarded into a proven numeric FORMAL of a known numeric
    // function. A numeric RETURN alone says nothing about its inputs: UUID's
    // `v7()` forwarded its byte buffer to `v7Bytes()`, whose return happened to
    // be misclassified numeric, and the old rule narrowed that buffer to f64.
    // Require the corresponding callee parameter itself to have a direct
    // numeric use. This retains the `run(n) { return fib(n) }` fast path while
    // refusing unrelated object/vector parameters.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && isNumericFunction?.(node.expression.text)) {
      const callee = oracle.valueDeclarationOf(node.expression);
      if (callee && ts.isFunctionDeclaration(callee)) {
        numericUse ||= node.arguments.some(
          (arg, index) => isReferenceTo(oracle, arg, param!) && hasDirectNumericUse(oracle, callee, index, anyValue),
        );
      }
    }

    // (1b) `typeof x` — the same unrepresentable distinction as `??`, one
    // operator over. An f64 slot cannot carry `undefined`: a call that omits
    // the argument pads the slot with `0`, so `typeof size` answers `"number"`
    // where the program requires `"undefined"`. Worse than a wrong answer, the
    // `typeof` lowering takes an **externref**, so an f64-narrowed parameter
    // emits an INVALID module — `call[0] expected type externref, found
    // local.get of type f64`. Measured on webpack's `formatSize`:
    //
    //   function f(size) {
    //     if (typeof size !== "number") return "unknown size";
    //     if (size <= 0) return "0 bytes";   // ← the numeric use that narrowed
    //     …
    //   }
    //
    // The arrow-function spelling of the same body already stayed dynamic and
    // answered correctly, so this only aligns the declaration form with it.
    if (ts.isTypeOfExpression(node) && isReferenceTo(oracle, node.expression, param!)) needsOriginal = true;
    if (anyValue && needsOriginalValue(oracle, node, param!)) needsOriginal = true;

    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (
        (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.QuestionQuestionEqualsToken) &&
        isReferenceTo(oracle, node.left, param!)
      ) {
        // f64 cannot preserve the distinction this operation observes:
        // unboxing `undefined` yields NaN, but `undefined ?? fallback` must
        // select the fallback while `NaN ?? fallback` must not. Keep this
        // parameter dynamic even when later arithmetic proves that every
        // present value is numeric.
        needsOriginal = true;
      }
      numericUse ||= isNumericOperand(oracle, node, param!, anyValue);
    }

    forEachChild(node, visit);
  }
  forEachChild(decl.body, visit);
  return numericUse && !needsOriginal;
}
