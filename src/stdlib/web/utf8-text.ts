// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) The text of bytes in UTF-8, without a byte order mark. */
import { Utf8Decoder } from "../encoding/utf8.js";

export function utf8Text(bytes: Uint8Array): string {
  const decoder = new Utf8Decoder();
  const text = decoder.write(bytes) + decoder.end();
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
