// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** PEP 263 applies only to byte sources. Decoded strings ignore encoding comments. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { bytes, str } from "./values.js";

function cookie(line: string) {
  return /^[ \t\f]*#.*?coding[:=][ \t]*([-\w.]+)/.exec(line)?.[1];
}

export function decodeSource(run: Evaluator, raw: string, at: Node): string {
  const bom = raw.startsWith("\xef\xbb\xbf");
  const source = bom ? raw.slice(3) : raw;
  const [first = "", second = ""] = source.split(/\r\n?|\n/, 2);
  const name = cookie(first) ?? (/^[ \t\f]*(?:#|$)/.test(first) ? cookie(second) : undefined);
  const encoding = name?.toLowerCase().replaceAll("_", "-") ?? "utf-8";
  const utf8 = encoding === "utf-8" || encoding.startsWith("utf-8-");
  if (bom && !utf8) return raise("SyntaxError", "encoding problem: " + encoding + " with BOM", at);
  if (utf8 && !/[\x80-\uffff]/.test(source)) return source;
  try {
    const decoded = run.callMethod(bytes(source), "decode", [str(utf8 ? "utf-8" : encoding)], at);
    if (decoded.kind !== "str") return refuse("source decoder must produce a known string", at);
    return decoded.value;
  } catch (error) {
    if (error instanceof Raised) {
      if (error.exception === "UnicodeDecodeError") return raise("SyntaxError", "(unicode error) " + error.text, at);
      if (error.exception === "LookupError") return raise("SyntaxError", "unknown encoding: " + encoding, at);
    }
    throw error;
  }
}
