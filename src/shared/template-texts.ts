// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

export interface TemplateTexts {
  /** The cooked texts (TV, §12.9.6.1); `undefined` where the part holds an invalid escape. */
  readonly cooked: readonly (string | undefined)[];
  /** The raw texts (TRV, §12.9.6.2): the source's own spelling, each line end as a line feed. */
  readonly raw: readonly string[];
  readonly substitutions: readonly ts.Expression[];
}

/** What the tag of `template` is given; one text more than there are substitutions. */
export function templateTexts(template: ts.TemplateLiteral): TemplateTexts {
  const spans = ts.isTemplateExpression(template) ? template.templateSpans : [];
  const parts = ts.isTemplateExpression(template) ? [template.head, ...spans.map((span) => span.literal)] : [template];
  return {
    cooked: parts.map((part) => (hasInvalidEscape(part) ? undefined : part.text)),
    raw: parts.map((part) => (part.rawText ?? part.text).replace(/\r\n?/g, "\n")),
    substitutions: spans.map((span) => span.expression),
  };
}

/** TypeScript's TokenFlags.ContainsInvalidEscape, which it keeps on the part without declaring it. */
const hasInvalidEscape = (part: ts.TemplateLiteralLikeNode): boolean =>
  (((part as { templateFlags?: number }).templateFlags ?? 0) & (1 << 11)) !== 0;
