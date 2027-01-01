// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10752) What a program's memory begins with, in one piece on whole pages, so that the system can put the pages of the
// program's file there. Most are never read, and copying 100 MB takes 30 ms.

import { WasmEncoder } from "../emit/encoder.js";
import { OP, SECTION } from "../emit/opcodes.js";
import { readSections } from "../emit/wasm-sections.js";
import { CodeReader } from "./code-reader.js";
import { readDataSegments, readImports } from "./decode-module.js";

/** Less than that is copied sooner than mapped. */
const LEAST = 1 << 20;
const PAGE = 1 << 16;
/** Apple Silicon uses 16 KiB pages. Windows caps alignment at 8 KiB. Check the actual page size at startup. */
export const imageAlignment = (system: string) => (system.includes("apple") ? 16384 : 4096);

/** Whether the data with so many bytes is such an image. */
export const isMemoryImage = (length: number): boolean => length >= LEAST && length % PAGE === 0;

/** `binary` with its data in one segment, where there is much of it with small gaps. */
export function withMemoryImage(binary: Uint8Array): Uint8Array {
  const sections = readSections(binary, "native program");
  const data = sections.find(({ id }) => id === SECTION.data);
  // The count is there for code that reads segments itself.
  if (!data || data.content.length < LEAST || sections.some(({ id }) => id === SECTION.dataCount)) return binary;
  // Another instance can have written into the gaps of an imported memory.
  if (sections.some((s) => s.id === SECTION.import && readImports(new CodeReader(s.content)).length)) return binary;
  const segments: { at: number; bytes: Uint8Array }[] = [];
  let isPlain = true;
  readDataSegments(new CodeReader(data.content, 0), ({ memory, offset, bytes }) => {
    if (memory !== 0 || offset?.kind !== "number" || offset.type !== "i32") isPlain = false;
    else segments.push({ at: Number(offset.bits), bytes });
  });
  if (!isPlain) return binary;
  const first = segments.reduce((least, { at }) => Math.min(least, at), Number.POSITIVE_INFINITY);
  const last = segments.reduce((most, { at, bytes }) => Math.max(most, at + bytes.length), 0);
  const start = Math.floor(first / PAGE) * PAGE;
  const image = new Uint8Array(Math.ceil((last - start) / PAGE) * PAGE);
  if (image.length > 2 * data.content.length) return binary;
  for (const { at, bytes } of segments) image.set(bytes, at - start);
  const joined = new WasmEncoder();
  joined.section(SECTION.data, (out) => {
    out.bytes([1, 0, OP.i32_const]); // One active segment in memory 0 with a constant offset.
    out.i32(start | 0);
    out.byte(OP.end);
    out.u32(image.length);
    out.bytes(image);
  });
  const end = data.content.byteOffset - binary.byteOffset + data.content.length;
  return Uint8Array.from(Buffer.concat([binary.subarray(0, data.start), joined.finish(), binary.subarray(end)]));
}
