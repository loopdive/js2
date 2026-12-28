// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { TEXT_DECODER } from "../src/stdlib/generated/encoding-library.js";

// Save each chunk separately so a delayed result cannot pass by concatenation.
const probe = String.raw`
function probe() {
  const b = (...values) => new Uint8Array(values);
  const stream = { stream: true };
  const be = new TextDecoder("utf-16be");
  const kept = new TextDecoder(" \tUnicodeFFFE\n", { ignoreBOM: true });
  const strict = new TextDecoder("unicodefffe", { fatal: true });
  const le = new TextDecoder("unicodefeff");
  const result = [be.encoding, kept.encoding, strict.encoding, le.encoding];
  function record(decoder, chunk, options = {}) {
    try { result.push(decoder.decode(chunk, options)); }
    catch (error) { result.push(error.name, error.message); }
  }
  result.push(be.decode(b(0, 65, 0x20, 0xac)), le.decode(b(65, 0, 0xac, 0x20)));
  result.push(be.decode(b(0xff, 0xfe, 0, 65)), kept.decode(b(0xfe, 0xff, 0, 65)));
  result.push(be.decode(b(0xfe), stream), be.decode(b(0xff, 0xd8), stream));
  result.push(be.decode(b(0x3d, 0xde), stream), be.decode(b(0), stream));
  result.push(be.decode(b(0xfe, 0xff)), be.decode(b(0xfe, 0xff, 0, 66)));
  result.push(be.decode(b(0xdc, 0, 0xd8, 0, 0, 65, 0xff)));
  result.push(be.decode(b(0xd8, 0, 0xd8, 0x3d, 0xde, 0)));
  result.push(be.decode(b(0xd8, 0, 0xdc), stream), be.decode());
  for (const bad of [b(1), b(0xd8, 0), b(0xdc, 0), b(0xd8, 0, 0, 65)]) {
    result.push(strict.decode(b(0, 65), stream));
    record(strict, bad);
    result.push(strict.decode(b(0xfe, 0xff, 0, 66)));
  }
  // Continue past the error to observe which byte, if any, the decoder retained.
  for (const label of ["utf-16be", "utf-16le"]) {
    const decoder = new TextDecoder(label, { fatal: true });
    const bad = label === "utf-16be" ? b(0xd8, 0x12, 0, 65) : b(0x12, 0xd8, 65, 0);
    for (let split = 0; split < bad.length; split++) {
      for (const more of [true, false]) {
        record(decoder, bad.subarray(0, split), stream);
        record(decoder, bad.subarray(split), { stream: more });
        record(decoder, more ? b(66) : b(0, 66));
      }
    }
    // Recover twice without a final decode in between. Web IDL coerces stream to boolean.
    for (let pass = 0; pass < 2; pass++) {
      record(decoder, bad.subarray(0, 2), { stream: 1 });
      record(decoder, bad.subarray(2), stream);
      record(decoder, bad.subarray(3), stream);
    }
    record(decoder, b());
  }
  for (const label of ["utf16be", "\u00a0utf-16be"]) {
    try { result.push(new TextDecoder(label).encoding); }
    catch (error) { result.push(error.name); }
  }
  return result.join("|");
}
`;

const expected = new Function(probe + "\nreturn probe();")();

it("matches Node in the generated decoder library", () => {
  expect(runInNewContext(TEXT_DECODER + "\n" + probe + "\nprobe()")).toBe(expected);
});

it("matches Node across UTF-16BE boundaries in standalone Wasm", { timeout: 120_000 }, async () => {
  const source =
    probe +
    `
    let answer = "";
    export function length(): number { answer = probe(); return answer.length; }
    export function unit(index: number): number { return answer.charCodeAt(index); }
  `;
  const result = await compile(source, { target: "standalone", ir: true, hostBridge: "off", emitWat: false });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const exports = new WebAssembly.Instance(module, {}).exports as Record<string, (index?: number) => number>;
  exports.__module_init?.();
  const length = exports.length!();
  expect(length).toBe(expected.length);
  let actual = "";
  for (let i = 0; i < length; i++) actual += String.fromCharCode(exports.unit!(i));
  expect(actual).toBe(expected);
});
