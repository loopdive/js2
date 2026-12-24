// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isStrictMode } from "./predicates.js";
import type { RegisterCheck } from "./required-syntax.js";

/**
 * #2708 — detect a legacy escape sequence in a string literal's RAW source text.
 *
 * Returns true when `raw` contains a LegacyOctalEscapeSequence (`\1`–`\7`, or
 * `\0` immediately followed by a decimal digit) or a NonOctalDecimalEscapeSequence
 * (`\8`, `\9`) — the escapes ES Annex B §12.9.4 permits only in non-strict code.
 * The lone `\0` NUL escape (not followed by a decimal digit) is intentionally NOT
 * flagged. Consecutive backslashes are handled so an escaped backslash (`\\8`)
 * is not misread as a legacy escape.
 */
function hasLegacyStringEscape(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "\\") continue;
    const next = raw[i + 1];
    // \1–\9 : LegacyOctal (1–7) or NonOctalDecimal (8,9)
    if (next >= "1" && next <= "9") return true;
    // \0 followed by a decimal digit → LegacyOctalEscapeSequence (e.g. \05, \012)
    if (next === "0") {
      const after = raw[i + 2];
      if (after >= "0" && after <= "9") return true;
    }
    i++; // consume the escaped character (so "\\8" skips the second backslash)
  }
  return false;
}

/** The legacy octal forms of Annex B in literals, whose TypeScript diagnostics the compiler tolerates. */
export function registerLegacyOctalChecks(on: RegisterCheck): void {
  // Check legacy octal literals (e.g. 077) and non-octal decimal integers (e.g. 08, 09)
  // — SyntaxError in strict mode
  // ES2015+ octal (0o77) is fine; only legacy forms are illegal
  on([ts.SyntaxKind.NumericLiteral], (ctx, node) => {
    if (ts.isNumericLiteral(node) && isStrictMode(node)) {
      const text = node.getText(ctx.sourceFile);
      // Legacy octal: starts with 0, followed by digits 0-7
      if (/^0[0-7]+$/.test(text) && text.length > 1) {
        ctx.addError(node, "Octal literals are not allowed in strict mode");
      }
      // Non-octal decimal integer: starts with 0, followed by digits 0-9 (containing 8 or 9)
      // e.g. 08, 09, 089 — these are "NonOctalDecimalIntegerLiteral" per ES spec
      if (/^0\d+$/.test(text) && text.length > 1 && !/^0[oOxXbB]/.test(text)) {
        if (/[89]/.test(text)) {
          ctx.addError(node, "Decimals with leading zeros are not allowed in strict mode");
        }
      }
    }
  });

  // #2708 — Legacy string-literal escapes are a SyntaxError in strict mode
  // (ES Annex B §12.9.4 only enables them in non-strict code). The TS scanner's
  // 1487/1488 errors are downgraded in compiler.ts so sloppy code compiles, so we
  // re-raise them here for strict code — mirroring the numeric-octal check above.
  //   • LegacyOctalEscapeSequence:    \1–\7, \0 followed by an octal/decimal digit
  //   • NonOctalDecimalEscapeSequence: \8 \9
  // The lone `\0` NUL escape (not followed by a decimal digit) stays legal.
  on([ts.SyntaxKind.StringLiteral], (ctx, node) => {
    if (ts.isStringLiteral(node) && isStrictMode(node)) {
      if (hasLegacyStringEscape(node.getText(ctx.sourceFile))) {
        ctx.addError(node, "Octal escape sequences are not allowed in strict mode");
      }
    }
  });

  // §12.9.6: a template holds no such escape in any mode, except a tagged one, whose cooked string is then undefined.
  on([ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateExpression], (ctx, node) => {
    if (ts.isTaggedTemplateExpression(node.parent) && node.parent.template === node) return;
    const strings = ts.isTemplateExpression(node)
      ? [node.head, ...node.templateSpans.map((span) => span.literal)]
      : [node];
    for (const string of strings)
      if (hasLegacyStringEscape(string.getText(ctx.sourceFile)))
        ctx.addError(string, "Octal escape sequences are not allowed in template strings");
  });
}
