// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * The text of a refusal or an abort without the compiler's own names for the place, and with the program's names and
 * numbers replaced, so that one gap has one text. An issue number (`#7842`) stays.
 */
export const gapKind = (detail = "") =>
  detail
    .replace(/^ir\/from-ast: /, "")
    .replace(/<module-init>\w*/g, "…")
    .replace(/\((?:…|[\w$]+)\)\s*$/, "")
    .replace(/"[^"]*"|`[^`]*`|'[^']*'/g, (name) => `${name[0]}x${name[0]}`)
    .replace(/\b(class|identifier|function|binding|export) [A-Za-z_$][\w$]*(?= |$)/g, "$1 x")
    .replace(/ in (?:…|[\w$<>.-]+)$/, "")
    .replace(/(?<!#)\b\d+/g, "N")
    .slice(0, 160)
    .trim();
