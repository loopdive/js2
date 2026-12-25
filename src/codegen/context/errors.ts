// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Shared codegen error reporting helpers.
 *
 * This module owns backend diagnostics plumbing that only depends on the
 * stable context layer.
 */
import { ts } from "../../ts-api.js";
import type { CodegenContext, CodegenError } from "./types.js";

/**
 * #1921 — diagnostic severity for the helpers below. Omitting it defaults to
 * `"error"`, which fails the build. Pass `"degrade"` only for a *deliberate*
 * compile-with-fallback-value site (and reference the tracking issue in the
 * message), or `"warning"` for a purely informational diagnostic.
 */
type ReportSeverity = NonNullable<CodegenError["severity"]>;

/**
 * #1921 — does this codegen diagnostic fail the build?
 *
 * The compile-failure gate keys on {@link CodegenError.severity}, not on a
 * `"Codegen error:"` message prefix. An omitted severity is treated as
 * `"error"` so a forgotten classification fails loudly instead of silently
 * degrading the binary with a stack-balancer placeholder (#1918). `"warning"`
 * (IR-fallback channel) and `"degrade"` (deliberate compile-with-fallback-value)
 * are non-fatal.
 */
export function isFatalCodegenDiagnostic(err: { severity?: CodegenError["severity"] }): boolean {
  return (err.severity ?? "error") === "error";
}

/** Extract source provenance from a node, returning {0,0} if not available. */
function extractLocation(node: ts.Node): { file?: string; line: number; column: number } {
  try {
    const sf = node.getSourceFile();
    if (sf) {
      const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart());
      return { file: sf.fileName, line: line + 1, column: character + 1 };
    }
  } catch {
    // Fall through to {0,0}
  }
  return { line: 0, column: 0 };
}

/**
 * Report a compile error with source location extracted from the given AST node.
 * Falls back to ctx.lastKnownNode when the node lacks source file context.
 *
 * #1921 — the diagnostic carries an explicit `severity: "error"` by default so
 * the compile-failure gate keys on severity rather than a `"Codegen error:"`
 * message prefix. Pass `"degrade"` for a deliberate compile-with-fallback site.
 */
export function reportError(
  ctx: CodegenContext,
  node: ts.Node,
  message: string,
  severity: ReportSeverity = "error",
  opts?: { readonly sticky?: true },
): void {
  let loc = extractLocation(node);
  // If the primary node yielded no location, try the last known good node
  if (loc.line === 0 && ctx.lastKnownNode && ctx.lastKnownNode !== node) {
    loc = extractLocation(ctx.lastKnownNode);
  }
  ctx.errors.push({
    message,
    line: loc.line,
    column: loc.column,
    severity,
    ...(loc.file ? { file: loc.file } : {}),
    ...(opts?.sticky ? { sticky: true } : {}),
  });
}

/**
 * (#4195) Collapse exact-duplicate diagnostics recorded from index `mark`
 * onward, keeping the first of each group.
 *
 * The caller is `compileDeclarations`, which runs `compileModuleInitBody()`
 * **twice** — pass 1 seeds closure/setup discovery, pass 2 emits against the
 * final inlinable-function registry. Pass 1's body is discarded, but
 * `ctx.errors` accumulated both passes, so every top-level diagnostic was
 * reported twice (measured: one top-level `eval` → "(2×)", two → "(4×)").
 *
 * **Collapse duplicates; do not truncate pass 1.** Truncating the pass-1 range
 * looks equivalent and is not: a callee reached from top level is inlined into
 * module init during pass 1 and is not re-reported by pass 2, so dropping that
 * range silently loses a refusal whose `throw` still ships — the #3725 failure
 * mode, measured at 1 → 0 warnings for an `eval` inside a top-level-called
 * function before this was written this way.
 *
 * Collapsing on (severity, line, column, message) can only remove a diagnostic
 * indistinguishable from one already kept, so no information is lost.
 * `sticky` is OR-ed so a sticky copy never demotes the survivor.
 */
export function dedupeDiagnosticsFrom(ctx: CodegenContext, mark: number): void {
  if (ctx.errors.length <= mark + 1) return;
  const seen = new Map<string, number>();
  const out = ctx.errors.slice(0, mark);
  for (const e of ctx.errors.slice(mark)) {
    const key = `${e.severity}\0${e.file ?? ""}\0${e.line}\0${e.column}\0${e.message}`;
    const at = seen.get(key);
    if (at === undefined) {
      seen.set(key, out.length);
      out.push(e);
    } else if (e.sticky) {
      out[at] = { ...out[at]!, sticky: true };
    }
  }
  ctx.errors.length = 0;
  for (const e of out) ctx.errors.push(e);
}

/**
 * Report a compile error when no AST node is available.
 * Uses ctx.lastKnownNode for location if possible.
 *
 * #1921 — defaults to `severity: "error"` (see {@link reportError}).
 */
export function reportErrorNoNode(
  ctx: CodegenContext,
  message: string,
  severity: ReportSeverity = "error",
  code?: string,
): void {
  const place = ctx.lastKnownNode ? extractLocation(ctx.lastKnownNode) : { line: 0, column: 0, file: undefined };
  ctx.errors.push({
    message,
    line: place.line,
    column: place.column,
    severity,
    ...(place.file ? { file: place.file } : {}),
    ...(code ? { code } : {}),
  });
}
