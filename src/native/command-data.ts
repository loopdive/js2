// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Only the separate data.ll holds the payloads. The initializer, passive sizes and external
// declarations in the other parts depend on the layout, so the plan keeps the complete segment headers.

import { createHash } from "node:crypto";
import { SECTION } from "../emit/opcodes.js";
import { readSections } from "../emit/wasm-sections.js";
import { CodeReader } from "./code-reader.js";
import { readDataSegments } from "./decode-module.js";
import { dataConstant, defineVariable } from "./llvm-definitions.js";

/** Keep every byte outside the payloads, including custom sections with programs for other threads.
 * Use the same length framing on both sides so that splitting or joining segments changes both keys. */
export function commandInputs(binary: Uint8Array, system = "") {
  const code = createHash("sha256");
  const data = createHash("sha256");
  const segments: Uint8Array[] = [];
  let from = 0;
  const keep = (end: number) => code.update(`${end - from}:`).update(binary.subarray(from, end));
  for (const { id, content } of readSections(binary, "native command")) {
    if (id !== SECTION.data) continue;
    const reader = new CodeReader(content, 0);
    readDataSegments(reader, ({ bytes }) => {
      const start = bytes.byteOffset - binary.byteOffset;
      keep(start).update(`${bytes.length}:`);
      from = start + bytes.length;
      data.update(`${bytes.length}:`).update(bytes);
      segments.push(bytes);
    });
  }
  return {
    hasData: segments.length !== 0,
    code: keep(binary.length).digest("hex"),
    data: data.digest("hex"),
    source: () => segments.map((bytes, i) => defineVariable(dataConstant(bytes, i, system), "hidden")).join("\n"),
  };
}
