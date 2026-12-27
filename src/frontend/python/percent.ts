// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The left side of `text % values`. */
import { refuse } from "./diagnostics.js";
import type { Node } from "./syntax.js";

/** `%-5.2f`: the letter behind it, and the rest as `format` writes it. */
export interface Conversion {
  readonly code: string;
  readonly spec: string;
}

/** The texts and conversions of `template`, in order. */
export function percentParts(template: string, at: Node): readonly (string | Conversion)[] {
  const parts: (string | Conversion)[] = [];
  let end = 0;
  for (const match of template.matchAll(/%(?:%|([-+ 0#]*)(\d*)(?:\.(\d*))?([a-zA-Z])|)/g)) {
    const [all, flags = "", width = "", precision, code] = match;
    parts.push(template.slice(end, match.index));
    end = match.index + all.length;
    if (all === "%%") parts.push("%");
    else if (!code || !"sradiuoxXeEfFgGc".includes(code))
      refuse(`the conversion '${template.slice(match.index, end + 1)}' is not supported`, at);
    else parts.push({ code, spec: specOf(flags, width, precision, code, at) });
  }
  return [...parts, template.slice(end)].filter((part) => part !== "");
}

function specOf(flags: string, width: string, precision: string | undefined, code: string, at: Node): string {
  const side = flags.includes("-") ? "<" : ">";
  const digits = precision === undefined ? "" : `.${precision || 0}`;
  if ("srac".includes(code)) return `${width && side + width}${code === "c" ? "" : digits}`;
  if (digits && "diuoxX".includes(code)) refuse(`a precision for '%${code}' is not supported`, at);
  const sign = flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
  const alternate = flags.includes("#") ? "#" : "";
  const zeros = flags.includes("0") && side === ">" ? "0" : "";
  const type = "iu".includes(code) ? "d" : code;
  return `${side === "<" ? side : ""}${sign}${alternate}${zeros}${width}${digits}${type}`;
}
