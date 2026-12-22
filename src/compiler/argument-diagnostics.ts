/**
 * Classification of TS2345 ("Argument of type 'X' is not assignable to
 * parameter of type 'Y'") diagnostics that are TypeScript fictions rather than
 * real runtime type errors.
 *
 * TS2345 is a HARD diagnostic in `src/compiler.ts` — one occurrence aborts the
 * compile before codegen runs. That is correct when the author stated a type
 * and the call site violates it, but wrong when the "declared" type was only
 * inferred by TypeScript from a shape that carries no runtime meaning. The
 * predicates here identify those inferred-type cases.
 */
import { JS_SOURCE_FILE_RE } from "../shared/js-source-file.js";
import ts from "typescript";

/**
 * Find the smallest node in `file` containing `pos`.
 */
export function findSmallestNodeAtPosition(file: ts.SourceFile, pos: number): ts.Node | undefined {
  function visit(node: ts.Node): ts.Node | undefined {
    if (pos < node.getStart(file) || pos >= node.getEnd()) return undefined;
    let found: ts.Node = node;
    node.forEachChild((child) => {
      const inner = visit(child);
      if (inner) found = inner;
    });
    return found;
  }
  return visit(file);
}

/**
 * Resolve the parameter an argument-assignability diagnostic (TS2345) is
 * complaining about: locate the argument node at `diag.start`, walk up to its
 * enclosing call/new expression, resolve the signature, and return the
 * parameter in that position.
 *
 * Returns undefined when any step fails, or when the parameter carries an
 * explicit type annotation — an annotation is the author's stated intent, so a
 * mismatch against it is never a false positive.
 */
function resolveUnannotatedArgumentParameter(
  diag: ts.Diagnostic,
  checker: ts.TypeChecker,
): ts.ParameterDeclaration | undefined {
  const file = diag.file;
  if (!file || diag.start === undefined) return undefined;
  const pos = diag.start;
  let n: ts.Node | undefined = findSmallestNodeAtPosition(file, pos);
  while (n && !ts.isCallExpression(n) && !ts.isNewExpression(n)) {
    n = n.parent;
  }
  if (!n || !(ts.isCallExpression(n) || ts.isNewExpression(n))) return undefined;
  const args = n.arguments;
  if (!args) return undefined;
  let argIdx = -1;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (pos >= a.getStart(file) && pos < a.getEnd()) {
      argIdx = i;
      break;
    }
  }
  if (argIdx < 0) return undefined;
  const paramDecl = checker.getResolvedSignature(n)?.getDeclaration()?.parameters?.[argIdx];
  if (!paramDecl || paramDecl.type) return undefined; // explicit annotation — respect it
  return paramDecl;
}

/**
 * #862: TypeScript infers `function f([,])` as `function f([,]: [any?])` — a tuple type.
 * A call site like `f(generator)` then trips TS2345 even though, in JS/TS at runtime,
 * a binding-pattern parameter destructures any iterable per ECMA-262 §13.3.3.6
 * (IteratorBindingInitialization). Suppress 2345 when the target parameter uses an
 * array/object binding pattern and lacks an explicit type annotation — the inferred
 * tuple type is a TypeScript fiction that does not reflect runtime semantics.
 */
export function isBindingPatternFalsePositive(diag: ts.Diagnostic, checker: ts.TypeChecker): boolean {
  if (diag.code !== 2345) return false;
  const paramDecl = resolveUnannotatedArgumentParameter(diag, checker);
  if (!paramDecl) return false;
  return ts.isArrayBindingPattern(paramDecl.name) || ts.isObjectBindingPattern(paramDecl.name);
}

/**
 * TypeScript infers an unannotated JS parameter's type from its default-value
 * initializer: `function f(prerelease = "")` becomes `prerelease: string`. A
 * call site passing anything wider then trips TS2345 even though the body may
 * handle the wider type explicitly — TypeScript's own shipped bundle does
 * exactly this in `semver.ts`:
 *
 * ```js
 * constructor(major, minor = 0, patch = 0, prerelease = "", build = "") {
 *   const prereleaseArray = prerelease ? isArray(prerelease) ? prerelease : prerelease.split(".") : emptyArray;
 * ```
 *
 * …called as `new Version(0, 0, 0, ["0"])`. The original `.ts` source declares
 * `prerelease?: string | readonly string[]`, but that annotation is erased in
 * the published JS, so the checker sees only the `""` default.
 *
 * In a JS file the inferred type is a TypeScript fiction with no runtime
 * meaning, so it must not gate codegen. Scoped to JS source files and to
 * parameters that have an initializer, no explicit annotation, and no JSDoc
 * type tag (JSDoc is the JS author's stated intent — respect it, same as an
 * annotation).
 */
export function isJsDefaultInferredParamFalsePositive(diag: ts.Diagnostic, checker: ts.TypeChecker): boolean {
  if (diag.code !== 2345) return false;
  if (!diag.file || !JS_SOURCE_FILE_RE.test(diag.file.fileName)) return false;
  const paramDecl = resolveUnannotatedArgumentParameter(diag, checker);
  if (!paramDecl?.initializer) return false;
  return !ts.getJSDocParameterTags(paramDecl).some((tag) => tag.typeExpression !== undefined);
}

/**
 * (#5013) Detect a TS2345 raised on the `searchElement` argument of
 * `Array.prototype.includes` / `indexOf` / `lastIndexOf`.
 *
 * These take an UNRESTRICTED value per spec — §23.1.3.16 compares it with
 * SameValueZero, §23.1.3.17/18 with IsStrictlyEqual — and simply answer
 * `false`/`-1` when nothing matches. TypeScript's lib types the parameter as the
 * element type `T`, which is stricter than the language, so `[42].includes("42")`
 * is a hard error and the whole program compiles to zero bytes. That is what the
 * `built-ins/Array/prototype/includes/samevaluezero.js` family reports — as a
 * COMPILE_ERROR row, not the wrong-answer row its baseline error string suggests.
 *
 * Downgrading alone would be a bug, not a fix: the codegen must also refuse to
 * COERCE the mismatched search value into the element type (see
 * `emitIncludesSearchValue`), or `"42"` becomes f64 42 and matches.
 *
 * Tightly scoped: only a 2345 whose node sits inside the FIRST argument of a
 * call to one of those three method names. Mirrors the #2616 Proxy-handler-trap
 * and #2741 `in`-operand downgrades.
 */
const ARRAY_SEARCH_METHODS = new Set(["includes", "indexOf", "lastIndexOf"]);

export function isArraySearchElementDiagnostic(diag: ts.Diagnostic): boolean {
  if (diag.code !== 2345) return false;
  const file = diag.file;
  if (!file || diag.start === undefined) return false;
  let n = findSmallestNodeAtPosition(file, diag.start);
  while (n) {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ARRAY_SEARCH_METHODS.has(n.expression.name.text)
    ) {
      const searchArg = n.arguments[0];
      return searchArg !== undefined && diag.start >= searchArg.getStart(file) && diag.start < searchArg.getEnd();
    }
    n = n.parent;
  }
  return false;
}

/**
 * (#8525) TypeScript checks the result of `y += "a"` against what `y` holds before the store, not against its declared
 * type: `number`, for a variable of the type `number | string`. A result that the declared type admits is no error.
 */
export function isJsCompoundStoreFalsePositive(diag: ts.Diagnostic, checker: ts.TypeChecker): boolean {
  if (diag.code !== 2322 || !diag.file || diag.start === undefined) return false;
  if (!JS_SOURCE_FILE_RE.test(diag.file.fileName)) return false;
  const target = findSmallestNodeAtPosition(diag.file, diag.start);
  const store = target?.parent;
  if (!target || !store || !ts.isBinaryExpression(store) || store.left !== target) return false;
  if (store.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken) return false;
  const variable = checker.getSymbolAtLocation(target)?.valueDeclaration;
  return (
    variable !== undefined &&
    checker.isTypeAssignableTo(checker.getTypeAtLocation(store), checker.getTypeAtLocation(variable))
  );
}
