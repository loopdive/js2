// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Source Map v3 generator for Wasm binaries.
 *
 * Wasm source maps use a slightly different convention than JS source maps:
 * - The generated output is one line, and a column is a byte offset of the binary
 * - The mappings field uses standard Base64 VLQ encoding
 * - Format follows: https://sourcemaps.info/spec.html
 */

import { emitSourceMappingURLSection, type SourceMapEntry } from "./binary.js";
import type { SourcePos } from "../wasm/model/instructions.js";
import { WasmEncoder } from "./encoder.js";

/** The URL a binary names its map with. */
export const sourceMapUrl = ({ sourceMapUrl = "module.wasm.map" }: { sourceMapUrl?: string }): string => sourceMapUrl;

export function appendSourceMapUrl(binary: Uint8Array, url: string): Uint8Array {
  const section = new WasmEncoder();
  emitSourceMappingURLSection(section, url);
  const bytes = section.finish();
  const combined = new Uint8Array(binary.length + bytes.length);
  combined.set(binary);
  combined.set(bytes, binary.length);
  return combined;
}

/** Source map v3 JSON structure */
export interface SourceMapV3 {
  version: 3;
  sources: string[];
  sourcesContent: (string | null)[];
  names: string[];
  mappings: string;
}

// Base64 VLQ encoding characters
const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encode a signed integer as a Base64 VLQ string */
export function encodeVLQ(value: number): string {
  let vlq = value < 0 ? (-value << 1) | 1 : value << 1;
  let encoded = "";
  do {
    let digit = vlq & 0x1f; // 5 bits
    vlq >>>= 5;
    if (vlq > 0) {
      digit |= 0x20; // continuation bit
    }
    encoded += BASE64_CHARS[digit];
  } while (vlq > 0);
  return encoded;
}

/** Decode a Base64 VLQ string back to a signed integer (for testing) */
export function decodeVLQ(encoded: string): { value: number; rest: string } {
  let vlq = 0;
  let shift = 0;
  let i = 0;
  let continuation = true;

  while (continuation && i < encoded.length) {
    const char = encoded[i]!;
    const digit = BASE64_CHARS.indexOf(char);
    if (digit === -1) throw new Error(`Invalid VLQ character: ${char}`);
    vlq |= (digit & 0x1f) << shift;
    continuation = (digit & 0x20) !== 0;
    shift += 5;
    i++;
  }

  // Convert from unsigned to signed
  const isNegative = (vlq & 1) === 1;
  const value = vlq >>> 1;

  return {
    value: isNegative ? -value : value,
    rest: encoded.slice(i),
  };
}

/**
 * Decode all VLQ segments from a mappings string.
 * Returns an array of segments, where each segment is an array of decoded values.
 * Groups are separated by semicolons (;) and segments within a group by commas (,).
 */
export function decodeMappings(mappings: string): number[][][] {
  const groups: number[][][] = [];
  const lines = mappings.split(";");

  for (const line of lines) {
    const segments: number[][] = [];
    if (line.length > 0) {
      const parts = line.split(",");
      for (const part of parts) {
        const values: number[] = [];
        let remaining = part;
        while (remaining.length > 0) {
          const { value, rest } = decodeVLQ(remaining);
          values.push(value);
          remaining = rest;
        }
        if (values.length > 0) {
          segments.push(values);
        }
      }
    }
    groups.push(segments);
  }

  return groups;
}

const samePosition = (left: SourcePos | undefined, right: SourcePos | undefined): boolean =>
  left?.file === right?.file && left?.line === right?.line && left?.column === right?.column;

/**
 * Generate a source map from wasm binary emission entries.
 *
 * The wasm convention has a single "line" whose columns are byte offsets, so a segment is
 * `[offset, source, line, column]`, or `[offset]` where code begins that comes from no source. All values are
 * relative to the segment before.
 *
 * @param entries Source map entries from binary emission
 * @param sourcesContent Optional map from file name to source content
 */
export function generateSourceMap(
  entries: readonly SourceMapEntry[],
  sourcesContent?: ReadonlyMap<string, string>,
): SourceMapV3 {
  const sources = new Map<string, number>();
  const segments: string[] = [];
  const previous = { wasmOffset: 0, source: 0, line: 0, column: 0 };
  let current: SourcePos | undefined;
  for (const { wasmOffset, sourcePos } of [...entries].sort((a, b) => a.wasmOffset - b.wasmOffset)) {
    if (samePosition(sourcePos, current)) continue;
    current = sourcePos;
    let segment = encodeVLQ(wasmOffset - previous.wasmOffset);
    previous.wasmOffset = wasmOffset;
    if (sourcePos) {
      const { file, line, column } = sourcePos;
      const source = sources.get(file) ?? sources.size;
      sources.set(file, source);
      segment += encodeVLQ(source - previous.source) + encodeVLQ(line - previous.line);
      segment += encodeVLQ(column - previous.column);
      Object.assign(previous, { source, line, column });
    }
    segments.push(segment);
  }
  return {
    version: 3,
    sources: [...sources.keys()],
    sourcesContent: [...sources.keys()].map((source) => sourcesContent?.get(source) ?? null),
    names: [],
    mappings: segments.join(","),
  };
}

/** The entries `map` was generated from. */
export function sourceMapEntries({ sources, mappings }: SourceMapV3): SourceMapEntry[] {
  const at = { wasmOffset: 0, source: 0, line: 0, column: 0 };
  return decodeMappings(mappings)
    .flat()
    .map(([offset = 0, source, line = 0, column = 0]) => {
      at.wasmOffset += offset;
      if (source === undefined) return { wasmOffset: at.wasmOffset, sourcePos: undefined };
      at.source += source;
      at.line += line;
      at.column += column;
      return {
        wasmOffset: at.wasmOffset,
        sourcePos: { file: sources[at.source]!, line: at.line, column: at.column },
      };
    });
}

/** `map` of code that was made from other sources: `locate` answers the place there, or none for code without one. */
export function relocateSourceMap(
  map: SourceMapV3,
  locate: (position: SourcePos) => SourcePos | undefined,
  sourcesContent: ReadonlyMap<string, string>,
): SourceMapV3 {
  const entries = sourceMapEntries(map).map(({ wasmOffset, sourcePos }) => ({
    wasmOffset,
    sourcePos: sourcePos && locate(sourcePos),
  }));
  return generateSourceMap(entries, sourcesContent);
}

/** The texts `map` holds, by source. */
export const sourceContents = ({ sources, sourcesContent }: SourceMapV3): ReadonlyMap<string, string> =>
  new Map(sources.flatMap((source, index) => (sourcesContent[index] == null ? [] : [[source, sourcesContent[index]]])));

/** `map` of a binary that got `bytes` more in front of its code. */
export function shiftSourceMap(map: SourceMapV3, bytes: number): SourceMapV3 {
  const entries = sourceMapEntries(map).map((entry) => ({ ...entry, wasmOffset: entry.wasmOffset + bytes }));
  return generateSourceMap(entries, sourceContents(map));
}
