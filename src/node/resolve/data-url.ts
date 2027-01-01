// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { Buffer } from "node:buffer";

// WHATWG data URLs exclude the fragment but include the query in the
// payload. The serialized href is ASCII. Preserve malformed percent escapes
// and replace ill-formed UTF-8 rather than throwing in decodeURIComponent.
function body(href: string) {
  const comma = href.indexOf(",");
  if (comma < 0) return;
  const bytes = href
    .slice(comma + 1)
    .replace(/%([\da-f]{2})/gi, (_, pair: string) => String.fromCharCode(parseInt(pair, 16)));
  try {
    const decoded = /; *base64\s*$/i.test(href.slice(0, comma)) ? atob(bytes) : bytes;
    return Buffer.from(decoded, "latin1")
      .toString("utf8")
      .replace(/^\uFEFF/, "");
  } catch {
    return;
  }
}

/** Decode only the payload. Fragments distinguish module instances. */
export function dataModule(url: URL) {
  const text = body(url.href.split("#", 1)[0]!);
  if (text === undefined) return { format: "invalid" } as const;
  if (url.pathname.startsWith("application/json;") || url.pathname.startsWith("application/json,"))
    return { format: "json", text } as const;
  if (/^\s*(text|application)\/javascript\s*[;,]/i.test(url.pathname)) return { format: "javascript", text } as const;
}
