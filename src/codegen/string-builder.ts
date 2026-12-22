// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #1210 — string-builder rewrite for `let s = ""; for (...) s += <expr>` patterns.
 *
 * Why: each `s += <expr>` in nativeStrings mode allocates one (and sometimes
 * two) WasmGC structs — a fresh `$ConsString` (via `__str_concat`) and the
 * implicit array allocations from the eventual flatten. A 60 000-iteration
 * `s += charAt(...)` loop allocates ≈60 000 cons nodes plus assorted i16
 * arrays, and the cumulative GC time exceeds 20s under wasmtime's reference
 * GC. Pre-allocating a doubling i16 buffer reduces allocations from O(N) to
 * O(log N) and keeps the working set tiny.
 *
 * The optimization runs only in `nativeStrings` mode. The js-string `+=`
 * path uses host-provided imports and is not subject to the same pressure.
 *
 * Detector preconditions for a `let s = ""` to qualify:
 *   1. Single VariableDeclaration, identifier name, initializer is the empty
 *      string literal `""`. `var`/`const` are excluded (let only).
 *   2. The very next statement in the same block is a single iteration
 *      statement (for / while / do-while).
 *   3. Inside the loop body, every reference to `s` is the LHS of `s += <expr>`.
 *      No reads (`s.length`, `s[i]`, etc.) — those would force a flatten and
 *      defeat the speed-up.
 *   4. `s` is not mutated again after the loop (only read).
 *   5. `s` is not captured by any closure inside the function.
 *
 * Bail safely on any uncertainty — losing the optimization is correct;
 * a wrong optimization corrupts results.
 */
import { ts, forEachChild } from "../ts-api.js";
import type { ValType } from "../ir/types.js";
import {
  STRING_BUILDER_INITIAL_CAP,
  STRING_BUILDER_TRIP_COUNT_OF_F64_BOUND,
  stringBuilderAppendCodeUnitInstrs,
  stringBuilderAppendStringInstrs,
  stringBuilderInitInstrs,
  stringBuilderPresizedAllocInstrs,
  stringBuilderReadInstrs,
  stringBuilderResetInstrs,
  type StringBuilderSlots,
} from "../backend/wasmgc/lowering/wasm-string-builder.js";
import { collectReferencedIdentifiers } from "./closures.js";
import { allocLocal } from "./context/locals.js";
import { snapshotSpeculative, rollbackSpeculative } from "./context/speculative.js";
import { compileExpression } from "./shared.js";
import type { CodegenContext, FunctionContext } from "./context/types.js";
import { nativeStrHelperHandle } from "./func-space.js";
import { nativeStringBuilderTypes } from "./native-strings.js";
import { isFunctionScopeBoundary } from "../ir/analysis/ast-scope.js";
import { planStringBuilderPresize, type StringBuilderPresizeInfo } from "../ir/analysis/string-builder-presize.js";
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";

export type { StringBuilderPresizeInfo } from "../ir/analysis/string-builder-presize.js";

/**
 * Scan a function body for `let s = ""; for (...) s += <expr>` patterns and
 * return the set of qualifying VariableDeclaration nodes. Caller stores this
 * as `fctx.pendingStringBuilders` so `compileVariableStatement` can detect
 * the rewrite when it reaches the matching declarator.
 *
 * When `presizeOut` is provided, any builder whose final length is provably a
 * runtime-known linear function of a loop bound (#1761) is additionally
 * recorded there keyed by its declaration, so the init site can presize the
 * buffer and the append sites can drop the cap-check.
 *
 * Only scans `nativeStrings` mode — caller should gate on `ctx.nativeStrings`.
 */
export function detectStringBuilders(
  ctx: CodegenContext,
  fnBody: ts.Block | ts.SourceFile | undefined,
  presizeOut?: Map<ts.VariableDeclaration, StringBuilderPresizeInfo>,
): Set<ts.VariableDeclaration> {
  const out = new Set<ts.VariableDeclaration>();
  if (!fnBody) return out;

  const candidates: {
    decl: ts.VariableDeclaration;
    name: string;
    loop: ts.IterationStatement;
    declStmt: ts.VariableStatement;
  }[] = [];

  // Phase 1: find adjacent (let s = ""; loop) pairs in every block of the
  // function body. Don't recurse into nested function scopes.
  function scanStatements(stmts: readonly ts.Statement[]): void {
    for (let i = 0; i + 1 < stmts.length; i++) {
      const cand = matchStringBuilderHead(stmts[i]!, stmts[i + 1]!);
      if (cand) candidates.push(cand);
    }
  }
  walkBlocksInScope(fnBody, scanStatements);

  if (candidates.length === 0) return out;

  // Phase 2: for each candidate, validate that the loop body uses `s` only
  // as a `+=` LHS, and that `s` is not captured or rewritten outside the
  // loop. Use TS symbol identity to be tolerant of shadowing.
  for (const cand of candidates) {
    if (!validateLoopBody(ctx, cand)) continue;
    if (!validateNoOtherWrites(ctx, cand, fnBody)) continue;
    if (isCapturedByClosure(ctx, cand, fnBody)) continue;
    out.add(cand.decl);
    // #1761: if the final length is provably `bound * unitsPerIter`, record
    // presize info. This is an additive optimisation — a builder that
    // qualifies for the buffer rewrite but not for presize still benefits
    // from the doubling buffer (unchanged behaviour).
    if (presizeOut) {
      const presize = planStringBuilderPresize(ctx.checker, cand.decl, cand.loop);
      if (presize) presizeOut.set(cand.decl, presize);
    }
  }
  return out;
}

function walkBlocksInScope(scope: ts.Node, visit: (stmts: readonly ts.Statement[]) => void): void {
  if (ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope)) {
    visit(scope.statements);
  }
  forEachChild(scope, (child) => {
    if (isFunctionScopeBoundary(child)) return; // don't cross fn boundaries
    if (ts.isBlock(child) || ts.isModuleBlock(child)) {
      visit(child.statements);
      forEachChild(child, (cc) => walkBlocksInScope(cc, visit));
      return;
    }
    walkBlocksInScope(child, visit);
  });
}

function isLoopStatement(node: ts.Node): node is ts.IterationStatement {
  return ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node);
}

interface CandidateHead {
  decl: ts.VariableDeclaration;
  name: string;
  loop: ts.IterationStatement;
  declStmt: ts.VariableStatement;
}

function matchStringBuilderHead(stmt: ts.Statement, next: ts.Statement): CandidateHead | null {
  if (!ts.isVariableStatement(stmt)) return null;
  // Only `let` (block-scoped, fresh per scope).
  if (!(stmt.declarationList.flags & ts.NodeFlags.Let)) return null;
  if (stmt.declarationList.declarations.length !== 1) return null;
  const decl = stmt.declarationList.declarations[0]!;
  if (!ts.isIdentifier(decl.name)) return null;
  if (!decl.initializer) return null;
  if (!ts.isStringLiteral(decl.initializer)) return null;
  if (decl.initializer.text !== "") return null;
  if (!isLoopStatement(next)) return null;
  return {
    decl,
    name: decl.name.text,
    loop: next,
    declStmt: stmt,
  };
}

function validateLoopBody(ctx: CodegenContext, cand: CandidateHead): boolean {
  const declSym = ctx.checker.getSymbolAtLocation(cand.decl.name);
  if (!declSym) return false;

  let ok = true;
  function visit(node: ts.Node): void {
    if (!ok) return;
    // Don't cross function boundaries — closure capture is rejected separately
    // by isCapturedByClosure (which is conservative).
    if (isFunctionScopeBoundary(node)) {
      const refs = new Set<string>();
      collectReferencedIdentifiers(node, refs);
      if (refs.has(cand.name)) ok = false;
      return;
    }
    if (ts.isIdentifier(node) && node.text === cand.name) {
      // Resolve the binding via TS symbol identity to tolerate shadowing
      // (a `let s` redeclared inside the loop body is a different symbol).
      const sym = ctx.checker.getSymbolAtLocation(node);
      if (sym !== declSym) return; // different binding → ignore
      // Identifier must be the LHS of `name += <expr>`.
      const parent = node.parent;
      if (
        !parent ||
        !ts.isBinaryExpression(parent) ||
        parent.left !== node ||
        parent.operatorToken.kind !== ts.SyntaxKind.PlusEqualsToken
      ) {
        ok = false;
        return;
      }
      return;
    }
    forEachChild(node, visit);
  }
  visit(cand.loop.statement);

  // Reject `for (...; cond; incr)` whose condition or incrementor reads `s`.
  if (ok && ts.isForStatement(cand.loop)) {
    const subParts: ts.Node[] = [];
    if (cand.loop.condition) subParts.push(cand.loop.condition);
    if (cand.loop.incrementor) subParts.push(cand.loop.incrementor);
    for (const part of subParts) {
      visit(part);
      if (!ok) break;
    }
  }
  // Reject `while (cond)` whose cond reads `s`.
  if (ok && ts.isWhileStatement(cand.loop)) {
    visit(cand.loop.expression);
  }
  if (ok && ts.isDoStatement(cand.loop)) {
    visit(cand.loop.expression);
  }

  return ok;
}

/**
 * Reject if `s` is written (assigned or `+=`-d) anywhere in the function
 * outside of the matched loop body. Tolerates the original `let s = ""`
 * declaration and reads after the loop.
 *
 * Conservative: any AssignmentExpression / postfix or prefix UnaryExpression
 * targeting an identifier whose symbol matches `decl.name`'s symbol triggers
 * a reject. This catches `s = "reset"`, `s += "x"` after the loop, `s++`
 * (nonsensical for strings but safe to reject).
 */
function validateNoOtherWrites(ctx: CodegenContext, cand: CandidateHead, scope: ts.Node): boolean {
  const declSym = ctx.checker.getSymbolAtLocation(cand.decl.name);
  if (!declSym) return false;

  let ok = true;
  function visit(node: ts.Node): void {
    if (!ok) return;
    if (node === cand.loop) return; // skip the matched loop body
    if (isFunctionScopeBoundary(node)) return;
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      const isAssignOp =
        op === ts.SyntaxKind.EqualsToken ||
        op === ts.SyntaxKind.PlusEqualsToken ||
        op === ts.SyntaxKind.MinusEqualsToken ||
        op === ts.SyntaxKind.AsteriskEqualsToken ||
        op === ts.SyntaxKind.SlashEqualsToken ||
        op === ts.SyntaxKind.PercentEqualsToken ||
        op === ts.SyntaxKind.AmpersandEqualsToken ||
        op === ts.SyntaxKind.BarEqualsToken ||
        op === ts.SyntaxKind.CaretEqualsToken ||
        op === ts.SyntaxKind.LessThanLessThanEqualsToken ||
        op === ts.SyntaxKind.GreaterThanGreaterThanEqualsToken ||
        op === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken ||
        op === ts.SyntaxKind.AsteriskAsteriskEqualsToken ||
        op === ts.SyntaxKind.BarBarEqualsToken ||
        op === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
        op === ts.SyntaxKind.QuestionQuestionEqualsToken;
      if (isAssignOp && ts.isIdentifier(node.left) && node.left.text === cand.name) {
        const sym = ctx.checker.getSymbolAtLocation(node.left);
        if (sym === declSym) {
          ok = false;
          return;
        }
      }
    }
    if (
      (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
      ts.isIdentifier(node.operand) &&
      node.operand.text === cand.name
    ) {
      const sym = ctx.checker.getSymbolAtLocation(node.operand);
      if (sym === declSym) {
        const op = node.operator;
        if (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken) {
          ok = false;
          return;
        }
      }
    }
    forEachChild(node, visit);
  }
  visit(scope);
  return ok;
}

function isCapturedByClosure(ctx: CodegenContext, cand: CandidateHead, scope: ts.Node): boolean {
  const declSym = ctx.checker.getSymbolAtLocation(cand.decl.name);
  if (!declSym) return true; // safe default
  let captured = false;
  function visit(node: ts.Node): void {
    if (captured) return;
    if (isFunctionScopeBoundary(node)) {
      // Skip the enclosing function itself — the scan only inspects nested
      // functions/arrows. The outer function is `scope`.
      const refs = new Set<string>();
      collectReferencedIdentifiers(node, refs);
      if (refs.has(cand.name)) {
        // Could be a nested fn that references a different binding with the
        // same name. Verify via symbol identity by walking the nested fn.
        let found = false;
        function inner(n: ts.Node): void {
          if (found) return;
          if (ts.isIdentifier(n) && n.text === cand.name) {
            const sym = ctx.checker.getSymbolAtLocation(n);
            if (sym === declSym) {
              found = true;
              return;
            }
          }
          forEachChild(n, inner);
        }
        inner(node);
        if (found) captured = true;
      }
      return;
    }
    forEachChild(node, visit);
  }
  forEachChild(scope, visit);
  return captured;
}

/**
 * Emit the buffer-init sequence for a string-builder binding. Allocates
 * `${name}$buf`, `${name}$len`, `${name}$cap`, `${name}$mat` locals,
 * registers them in `fctx.stringBuilders`, and emits initialization that
 * sets `buf := array.new_default 16`, `len := 0`, `cap := 16`, `mat := null`.
 *
 * #1761: when `presize` is supplied, the buffer is allocated once at the
 * provably-final length `bound * unitsPerIter` instead of the doubling
 * initial 16, the recorded capacity matches, and `sb.presized` is set so the
 * append sites drop the per-append `len+1 > cap` cap-check (the capacity is
 * proven sufficient for every append). `bound` is evaluated once here, before
 * the loop runs — sound because the analysis proved it loop-invariant. A
 * non-positive bound yields a 0-length buffer; the loop then runs 0 times and
 * appends nothing, so the empty buffer is correct (any later read of the
 * never-grown builder materialises a 0-length string).
 *
 * Caller is responsible for calling this from the variable-statement
 * dispatcher when it sees a decl present in `fctx.pendingStringBuilders`,
 * and for ensuring native string helpers have been emitted (so
 * `__str_buf_next_cap` is available when a later append needs it).
 */
export function compileStringBuilderInit(
  ctx: CodegenContext,
  fctx: FunctionContext,
  name: string,
  presize?: StringBuilderPresizeInfo,
): void {
  const slots = {
    buf: allocLocal(fctx, `${name}$buf`, { kind: "ref_null", typeIdx: ctx.nativeStrDataTypeIdx }),
    len: allocLocal(fctx, `${name}$len`, { kind: "i32" }),
    cap: allocLocal(fctx, `${name}$cap`, { kind: "i32" }),
    mat: allocLocal(fctx, `${name}$mat`, { kind: "ref_null", typeIdx: ctx.anyStrTypeIdx }),
  };
  const t = nativeStringBuilderTypes(ctx);
  // #1761: presize when the bound compiles to a number, else keep doubling.
  const presized = presize !== undefined && emitPresizedBufferAlloc(ctx, fctx, presize, { ...slots, presized: true });
  const sb: StringBuilderSlots = { ...slots, presized };
  fctx.body.push(
    ...neutralToGc(
      presized ? stringBuilderResetInstrs(t, sb) : stringBuilderInitInstrs(t, sb, STRING_BUILDER_INITIAL_CAP),
    ),
  );
  if (!fctx.stringBuilders) fctx.stringBuilders = new Map();
  fctx.stringBuilders.set(name, sb);
}

/**
 * #1761 — compile the loop bound to an i32 and emit the presized buffer.
 * Returns `false` when the bound does not compile to a number; the caller
 * then falls back to the doubling buffer.
 */
function emitPresizedBufferAlloc(
  ctx: CodegenContext,
  fctx: FunctionContext,
  presize: StringBuilderPresizeInfo,
  sb: StringBuilderSlots,
): boolean {
  // #1919 — a failed bound compile rolls back the body, locals, late imports
  // and errors it leaked.
  const snap = snapshotSpeculative(ctx, fctx);
  // (#7291) Only an integer literal may compile as i32: an i32 hint would
  // truncate an f64 bound, but `i < 2.5` runs 3 times.
  const integerLiteral = ts.isNumericLiteral(presize.boundExpr) && Number.isInteger(Number(presize.boundExpr.text));
  const boundType = compileExpression(ctx, fctx, presize.boundExpr, { kind: integerLiteral ? "i32" : "f64" });
  if (boundType?.kind === "f64") {
    fctx.body.push(...neutralToGc(STRING_BUILDER_TRIP_COUNT_OF_F64_BOUND));
  } else if (boundType?.kind !== "i32") {
    rollbackSpeculative(ctx, fctx, snap);
    return false;
  }
  const boundTmp = allocLocal(fctx, `__sb_bound_${fctx.locals.length}`, { kind: "i32" });
  fctx.body.push(
    ...neutralToGc(stringBuilderPresizedAllocInstrs(nativeStringBuilderTypes(ctx), sb, boundTmp, presize.unitsPerIter)),
  );
  return true;
}

/**
 * Append the `ref $AnyString` on the stack to the builder. The detector
 * matches `s += <expr>` only as a statement, so nothing is left on the stack.
 */
export function compileStringBuilderAppend(ctx: CodegenContext, fctx: FunctionContext, sb: StringBuilderSlots): void {
  // Resolve at emit time: an earlier `addImport` may have moved the helpers (#3909).
  const flatten = lookupModuleFuncByName(ctx, "__str_flatten");
  const nextCap = lookupModuleFuncByName(ctx, "__str_buf_next_cap");
  // Both helpers are emitted with the native string runtime; validation
  // reports their absence.
  if (flatten < 0 || nextCap < 0) return;
  const rhs = allocLocal(fctx, `__sb_rhs_${fctx.locals.length}`, { kind: "ref_null", typeIdx: ctx.nativeStrTypeIdx });
  const rhsLen = allocLocal(fctx, `__sb_rhsLen_${fctx.locals.length}`, { kind: "i32" });
  const needed = allocLocal(fctx, `__sb_needed_${fctx.locals.length}`, { kind: "i32" });
  const oldBuf = sb.presized ? undefined : allocOldBuf(ctx, fctx, "__sb_oldBuf_");
  fctx.body.push(
    ...neutralToGc(
      stringBuilderAppendStringInstrs(
        nativeStringBuilderTypes(ctx),
        sb,
        { rhs, rhsLen, needed, oldBuf },
        { flatten, nextCap },
      ),
    ),
  );
}

/**
 * #1744 — append the i32 code unit on the stack without materialising a
 * one-unit `$NativeString`: the `s += x.charAt(i)` hot path. `charAt` is
 * code-unit indexed, so copying the raw unit is exact.
 */
export function emitStringBuilderAppendCodeUnit(
  ctx: CodegenContext,
  fctx: FunctionContext,
  sb: StringBuilderSlots,
): void {
  // #1761: a presized builder never grows and needs no growth helper.
  const nextCap = sb.presized ? 0 : lookupModuleFuncByName(ctx, "__str_buf_next_cap");
  if (nextCap < 0) {
    fctx.body.push({ op: "drop" });
    return;
  }
  const cu = allocLocal(fctx, `__sb_cu_${fctx.locals.length}`, { kind: "i32" });
  const needed = allocLocal(fctx, `__sb_needed1_${fctx.locals.length}`, { kind: "i32" });
  const oldBuf = sb.presized ? undefined : allocOldBuf(ctx, fctx, "__sb_oldBuf1_");
  fctx.body.push(
    ...neutralToGc(
      stringBuilderAppendCodeUnitInstrs(nativeStringBuilderTypes(ctx), sb, { cu, needed, oldBuf }, nextCap),
    ),
  );
}

/** #1580 — push the builder's contents as `ref $NativeString`, cached in `mat`. */
export function emitStringBuilderRead(ctx: CodegenContext, fctx: FunctionContext, sb: StringBuilderSlots): ValType {
  fctx.body.push(...neutralToGc(stringBuilderReadInstrs(nativeStringBuilderTypes(ctx), sb)));
  return { kind: "ref", typeIdx: ctx.nativeStrTypeIdx };
}

function allocOldBuf(ctx: CodegenContext, fctx: FunctionContext, prefix: string): number {
  return allocLocal(fctx, `${prefix}${fctx.locals.length}`, { kind: "ref_null", typeIdx: ctx.nativeStrDataTypeIdx });
}

/** Helper to look up an active builder by binding name. */
export function getBuilderInfo(fctx: FunctionContext, name: string): StringBuilderSlots | undefined {
  return fctx.stringBuilders?.get(name);
}

/**
 * Resolve a native-string helper to a function handle. Returns -1 when the
 * helper is not registered.
 *
 * Historically this deliberately bypassed `ctx.nativeStrHelpers` and
 * `ctx.funcMap` (both could hold stale indices when `addImport` bumped
 * `numImportFuncs` without shifting previously-registered entries) in favour of
 * a positional `numImportFuncs + i` scan.
 *
 * (#3909) That preference is now backwards: `nativeStrHelpers` holds
 * STABLE-regime handles that no shifter touches, while the positional scan
 * yields a LIVE index whose correctness depends on every later shifter — and
 * the shift guard stops tracking it once the import count climbs past it.
 * `nativeStrHelperHandle` prefers the stable handle and keeps the scan as the
 * fallback for helpers not yet on stable minting.
 */
function lookupModuleFuncByName(ctx: CodegenContext, name: string): number {
  return nativeStrHelperHandle(ctx, name) ?? -1;
}
