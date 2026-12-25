// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) The text of bytes in UTF-8. */
import { Utf8Decoder } from "../encoding/utf8.js";

export function utf8Text(bytes: ArrayLike<number>): string {
  const decoder = new Utf8Decoder();
  return decoder.write(bytes) + decoder.end();
}

/** The same without a byte order mark, which begins a whole text and no part of one. */
export function utf8Document(bytes: Uint8Array): string {
  const text = utf8Text(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
