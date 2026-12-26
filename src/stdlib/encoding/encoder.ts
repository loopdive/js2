// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9339) `TextEncoder` of the global object. */
import { utf8Bytes } from "./utf8.js";

class TextEncoder {
  readonly encoding = "utf-8";

  encode(text = ""): Uint8Array {
    return utf8Bytes(String(text));
  }

  /** Writes whole characters only, as many as fit. */
  encodeInto(text: string, target: Uint8Array): { read: number; written: number } {
    let read = 0;
    let written = 0;
    while (read < text.length) {
      const character = String.fromCodePoint(text.codePointAt(read)!);
      const bytes = utf8Bytes(character);
      if (written + bytes.length > target.length) break;
      target.set(bytes, written);
      read += character.length;
      written += +bytes.length;
    }
    return { read, written };
  }
}
// As in Node, a loop over the global object does not see it.
Object.defineProperty(globalThis, "TextEncoder", { value: TextEncoder, writable: true, configurable: true });
