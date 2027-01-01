// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10995. Exercise the C code after js2 has relocated it, with Node's checked-in JS above it.
import { createContext, runInContext } from "node:vm";
import * as zlib from "node:zlib";
import { expect, it } from "vitest";
import { finishCodecs } from "../src/compiler/joined-codecs.js";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { SECTION } from "../src/emit/opcodes.js";
import { readSections } from "../src/emit/wasm-sections.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import { libraryText, wholeModules } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { defineFunction } from "../src/runtime/platform/host-functions.js";
import { createRandomHost } from "../src/runtime/random-host.js";
import { CODEC } from "../src/shared/contracts/engine-abi.js";
import { CODEC_SOURCE } from "../src/stdlib/generated/node-codecs.js";
import PIN from "../scripts/node-tests/pin.json" with { type: "json" };
import { compileOnLibrary } from "./helpers/program-on-library.js";
import { storedLibrary } from "./helpers/stored-library.js";

it("leaves deflate-only programs free of the codec bridge", () => {
  const text = (member: string) =>
    libraryText(SHIPPED_LIBRARY, new Map([["zlib", new Set([member])]]), (name) => name === member);
  expect(text("gzipSync")).not.toContain("__js2b_codec");
  for (const member of ["createBrotliDecompress", "zstdCompressSync"]) expect(text(member)).toContain("__js2b_codec");
});

function codec() {
  const module = createEmptyModule();
  module.memories.push({ min: 1 });
  expect(finishCodecs(module)).toBe(module);
  const number = { kind: "f64" } as const;
  const index = defineFunction(
    module,
    "test:" + CODEC,
    { params: [number, number], results: [number] },
    { locals: [], body: [{ op: "local.get", index: 0 }] },
  );
  module.exports.push({ name: "codec", desc: { kind: "func", index } });
  const binary = emitBinary(finishCodecs(module));
  const compiled = new WebAssembly.Module(binary as BufferSource);
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  return new WebAssembly.Instance(compiled).exports.codec;
}

function guest() {
  const source = libraryText(SHIPPED_LIBRARY, wholeModules(["zlib", "buffer"]), () => true);
  const context = createContext({
    __js2b_codec: codec(),
    __js2wasm_has_slot: () => false,
    __js2wasm_slot() {},
    __js2wasm_async_context() {},
    __js2wasm_track_rejections() {},
    __js2wasm_run_jobs() {},
  });
  const gaps: string[] = [];
  const load = runInContext("(" + source + ")", context)(gaps, "/");
  const own = load("buffer").Buffer as typeof Buffer;
  const copy = (bytes: Uint8Array) => own.from(Buffer.from(bytes).toString("hex"), "hex");
  return { z: load("zlib") as typeof zlib, copy, gaps };
}

it("reads native frames and produces interoperable frames even across small unaligned buffers", () => {
  expect(CODEC_SOURCE).toBe(PIN.commit);
  const { z, copy, gaps } = guest();
  const data = Buffer.alloc(65549);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37) ^ (i >>> 7);
  for (const [pack, unpack] of [
    ["brotliCompressSync", "brotliDecompressSync"],
    ["zstdCompressSync", "zstdDecompressSync"],
  ] as const) {
    for (const input of [Buffer.alloc(0), Buffer.from("x"), Buffer.from("abc".repeat(16530)), data]) {
      const packed = Buffer.from(z[pack](copy(input), { chunkSize: 67 }));
      expect(zlib[unpack](packed).equals(input)).toBe(true);
      const decoded = z[unpack](copy(zlib[pack](input)), { chunkSize: 67 });
      expect(Buffer.from(decoded).equals(input)).toBe(true);
    }
  }
  expect(gaps).toEqual([]);
}, 60000);

it("distinguishes concatenated frames, trailing data, truncation and pledged size errors", () => {
  const { z, copy, gaps } = guest();
  const frame = zlib.zstdCompressSync("left");
  const pair = Buffer.concat([frame, zlib.zstdCompressSync("right")]);
  expect(z.zstdDecompressSync(copy(pair)).toString()).toBe("leftright");
  const junk = copy(Buffer.concat([frame, Buffer.from("junk")]));
  expect(z.zstdDecompressSync(junk).toString()).toBe("left");
  // Node 24.24 also accepts these options, ahead of the installed declarations.
  const strict: zlib.ZstdOptions & { rejectGarbageAfterEnd: boolean } = { rejectGarbageAfterEnd: true };
  const pledge: zlib.ZstdOptions & { pledgedSrcSize: number } = { pledgedSrcSize: 3 };
  expect(() => z.zstdDecompressSync(junk, strict)).toThrow(
    expect.objectContaining({ code: "ERR_TRAILING_JUNK_AFTER_STREAM_END" }),
  );
  expect(() => z.zstdDecompressSync(copy(frame.subarray(0, -1)))).toThrow(
    expect.objectContaining({ code: "Z_BUF_ERROR" }),
  );
  expect(() => z.zstdCompressSync("data", pledge)).toThrow(
    expect.objectContaining({ code: "ZSTD_error_srcSize_wrong" }),
  );
  expect(() => z.brotliDecompressSync(copy(zlib.brotliCompressSync("hello").subarray(0, -1)))).toThrow(
    expect.objectContaining({ code: "Z_BUF_ERROR" }),
  );
  expect(gaps).toEqual([]);
}, 60000);

it(
  "keeps the numeric bridge private and links it in static, dynamic and linear programs",
  { timeout: 300000 },
  async () => {
    const builtin = "Math.codec = (op, value) => __js2b_codec(op, value);";
    const bytes = await storedLibrary(builtin, "js", { asksHost: "random", besideLinear: true });
    const program = `
    if (typeof __js2b_codec !== "undefined") throw Error("public codec entry");
    const a=Math.codec(0,8), b=Math.codec(0,11);
    if(!(a>0 && b>0 && a!==b && Math.codec(1,a)===1 && Math.codec(2,0)===0 &&
         Math.codec(1,a)===0 && Math.codec(1,b)===1 && Math.codec(2,0)===0)) throw Error("invalid codec handles");
  `;
    for (const extra of [{}, { libraryLink: "dynamic" }, { target: "linear", backend: "linear" }] as const) {
      const result = await compileOnLibrary(program, decodeLibrary(bytes), { hostServices: "random", ...extra });
      expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
      const imports: WebAssembly.Imports = { env: { __random_bits: createRandomHost() } };
      const load = (binary: Uint8Array) =>
        new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), imports).exports;
      if (result.libraryModule) imports[result.libraryModule.name] = load(result.libraryModule.binary);
      const start = load(result.binary).__module_init;
      if (typeof start === "function") start();
      else expect(readSections(result.binary, "program").some(({ id }) => id === SECTION.start)).toBe(true);
    }
  },
);
