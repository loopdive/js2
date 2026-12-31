import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";

// ── Helpers ──────────────────────────────────────────────────────────

/** Read an unsigned LEB128 value from a byte array at the given offset.
 *  Returns [value, bytesConsumed]. */
function readULEB128(bytes: Uint8Array, offset: number): [number, number] {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (true) {
    const byte = bytes[pos]!;
    result |= (byte & 0x7f) << shift;
    pos++;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return [result, pos - offset];
}

/** Read a UTF-8 string with LEB128 length prefix */
function readName(bytes: Uint8Array, offset: number): [string, number] {
  const [len, lenSize] = readULEB128(bytes, offset);
  const strBytes = bytes.slice(offset + lenSize, offset + lenSize + len);
  const str = new TextDecoder().decode(strBytes);
  return [str, lenSize + len];
}

interface ParsedSection {
  id: number;
  name?: string; // for custom sections
  start: number; // byte offset of the section id
  offset: number; // byte offset of section payload in the binary
  size: number;
  payload: Uint8Array;
}

/** Parse all sections from a wasm binary */
function parseSections(binary: Uint8Array): ParsedSection[] {
  const sections: ParsedSection[] = [];
  let pos = 8; // skip magic + version

  while (pos < binary.length) {
    const start = pos;
    const id = binary[pos]!;
    pos++;
    const [size, sizeLen] = readULEB128(binary, pos);
    pos += sizeLen;
    const payloadStart = pos;
    const payload = binary.slice(pos, pos + size);
    pos += size;

    let name: string | undefined;
    if (id === 0) {
      // Custom section: read name
      const [n] = readName(payload, 0);
      name = n;
    }

    sections.push({ id, name, start, offset: payloadStart, size, payload });
  }

  return sections;
}

// ── Tests ────────────────────────────────────────────────────────────

// Standalone (the default target) objects come from the executable pipeline (#8082).

// Use a shared compilation result to avoid repeated TS compilation overhead.
// Each describe block compiles once and runs multiple assertions.

describe("Object file emission", () => {
  it("existing emitBinary still works the same", { timeout: 15000 }, async () => {
    const result = await compile(`
      export function add(a: number, b: number): number {
        return a + b;
      }
    `);
    expect(result.success).toBe(true);
    expect(result.binary.length).toBeGreaterThan(8);
    expect(result.binary[0]).toBe(0x00);
    expect(result.binary[1]).toBe(0x61);
    expect(result.binary[2]).toBe(0x73);
    expect(result.binary[3]).toBe(0x6d);
  });

  it("the source-map encoding writes emitBinary's bytes plus only the sourceMappingURL section", async () => {
    const source = `
      class Point { x: number; constructor(x: number) { this.x = x; } }
      export function f(n: number): number { try { return new Point(n).x; } catch (e) { return -1; } }
    `;
    const plain = await compile(source);
    const mapped = await compile(source, { sourceMap: true });
    expect(plain.success && mapped.success).toBe(true);
    const last = parseSections(mapped.binary).at(-1)!;
    expect(last.name).toBe("sourceMappingURL");
    expect(mapped.binary.slice(0, last.start)).toEqual(plain.binary);
  });
});
