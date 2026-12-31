// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9701 — Node's own `zlib` in a WASI command, on js2's deflate.

import { createHash, randomBytes } from "node:crypto";
import * as zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { BitReader } from "../src/stdlib/compression/bit-reader.js";
import { Compressor } from "../src/stdlib/compression/compressor.js";
import type { Container } from "../src/stdlib/compression/containers.js";
import { Decompressor } from "../src/stdlib/compression/decompressor.js";
import type { DeflateOptions } from "../src/stdlib/compression/deflate.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const DEFAULTS: DeflateOptions = { level: 6, strategy: 0, windowBits: 15, memLevel: 8 };
const [NO_FLUSH, FINISH] = [0, 4];

function* parts(bytes: Uint8Array, size: number): Generator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

/** What `fill` puts into one place of `size` bytes after the other, until one is not filled. */
function collect(size: number, fill: (place: Uint8Array) => number): Uint8Array[] {
  for (const filled: Uint8Array[] = []; ; ) {
    const place = new Uint8Array(size);
    const count = fill(place);
    filled.push(place.subarray(0, count));
    if (count < size) return filled;
  }
}

function pack(
  container: Container,
  bytes: Uint8Array,
  options: Partial<DeflateOptions> = {},
  flush = NO_FLUSH,
): Buffer {
  const compressor = new Compressor(container, { ...DEFAULTS, ...options });
  const packed: Uint8Array[] = [];
  const write = (part: Uint8Array, how: number) => {
    compressor.write(part, how);
    packed.push(...collect(1000, (place) => compressor.take(place)));
  };
  for (const part of parts(bytes, flush === NO_FLUSH ? bytes.length : 7000)) write(part, flush);
  write(new Uint8Array(0), FINISH);
  return Buffer.concat(packed);
}

function unpack(container: Container | undefined, bytes: Uint8Array, size: number, room: number): Buffer {
  const decompressor = new Decompressor(container, 15, undefined);
  const bits = new BitReader();
  const unpacked: Uint8Array[] = [];
  for (const part of parts(bytes, size)) {
    bits.open(part);
    unpacked.push(...collect(room, (place) => decompressor.read(bits, place)));
  }
  expect(decompressor.isFinished).toBe(true);
  return Buffer.concat(unpacked);
}

const WORDS = ["alpha", "beta", "gamma", "delta"];
const text = Buffer.from(
  Array.from({ length: 20_000 }, (_, i) => WORDS[(i * i * 7 + Math.floor(i / 5)) % 4]! + ((i * i) % 977)).join(" "),
);

describe("#9701 deflate", () => {
  // SHA-1 of what the original zlib 1.3 makes of the text; Node's own zlib is Chromium's, which chooses differently.
  it.each([
    [{ level: 1 }, "230de2df71f8661c"],
    [{ level: 3 }, "957df3bc8137a16e"],
    [{ level: 4 }, "136ed049e224b9f7"],
    [{ level: 6 }, "6088e35d9e2ce7cd"],
    [{ level: 9 }, "5fb880b4223e0e41"],
    [{ strategy: 1 }, "d8fde517cc024c93"],
    [{ strategy: 2 }, "c95f4e298c5b4958"],
    [{ strategy: 3 }, "c95f4e298c5b4958"],
    [{ strategy: 4 }, "475ab6a40186a68b"],
    [{ windowBits: 9, memLevel: 1 }, "5a6d532c4d6420db"],
    [{ windowBits: 12, memLevel: 9, level: 9 }, "7e19dd7517f99e8e"],
  ])("makes the bytes of zlib with %j", (options, expected) => {
    expect(
      createHash("sha1")
        .update(pack("zlib", text, options))
        .digest("hex")
        .slice(0, 16),
    ).toBe(expected);
  });

  const messages: [string, Buffer][] = [
    ["nothing", Buffer.alloc(0)],
    ["a byte", Buffer.from("a")],
    ["zeros", Buffer.alloc(150_000)],
    ["noise", randomBytes(150_000)],
    ["a text", text],
  ];
  it.each(messages)("is read by zlib, and reads what zlib made: %s", (_name, message) => {
    for (const options of [{ level: 0 }, { level: 1 }, { level: 9 }, { strategy: 3 }, { windowBits: 9, memLevel: 1 }]) {
      expect(zlib.gunzipSync(pack("gzip", message, options)).equals(message)).toBe(true);
      expect(zlib.inflateSync(pack("zlib", message, options)).equals(message)).toBe(true);
      expect(unpack("raw", zlib.deflateRawSync(message, options), 5000, 777).equals(message)).toBe(true);
      expect(unpack(undefined, zlib.deflateSync(message, options), 1e9, 16384).equals(message)).toBe(true);
    }
    for (const flush of [1, 2, 3, 5])
      expect(zlib.inflateRawSync(pack("raw", message, {}, flush)).equals(message)).toBe(true);
  });

  it("reads data that comes byte by byte, into a single byte", () => {
    const message = text.subarray(0, 3000);
    expect(unpack(undefined, zlib.gzipSync(message), 1, 1).equals(message)).toBe(true);
  });

  it("skips what the header of gzip can hold", () => {
    const [head, body] = [zlib.gzipSync("message").subarray(0, 10), zlib.gzipSync("message").subarray(10)];
    head[3] = 2 + 4 + 8 + 16;
    const named = Buffer.concat([head, Buffer.from("\x03\0ext" + "name\0" + "comment\0", "latin1")]);
    const check = Buffer.alloc(2);
    check.writeUInt16LE(zlib.crc32(named) & 0xffff);
    expect(String(unpack("gzip", Buffer.concat([named, check, body]), 3, 100))).toBe("message");
    check[0]! ^= 1;
    expect(() => unpack("gzip", Buffer.concat([named, check, body]), 3, 100)).toThrow("header crc mismatch");
  });

  it("refuses broken data as zlib does", () => {
    const failure = (action: () => unknown): string | undefined => {
      try {
        action();
        return undefined;
      } catch (error) {
        return (error as Error).message;
      }
    };
    const packed = zlib.deflateRawSync(text.subarray(0, 5000));
    let refused = 0;
    for (let at = 0; at < 400; at++) {
      const broken = Buffer.from(packed);
      broken[at]! ^= 1 << (at % 8);
      const expected = failure(() => zlib.inflateRawSync(broken));
      // Data that only ends too early, or goes on behind its end, is what the binding deals with.
      if (expected === undefined || expected === "unexpected end of file") continue;
      refused++;
      expect(failure(() => unpack("raw", broken, 1e9, 16384))).toBe(expected);
    }
    expect(refused).toBeGreaterThan(50);
  });
});

const PROGRAM = `
import zlib from "node:zlib";
import { promisify } from "node:util";
const show = (name, value) => console.log(\`\${name}: \${value}\`);
const words = Array.from({ length: 6000 }, (_, i) => ["alpha", "beta", "gamma", "delta"][(i * i) % 4] + (i % 97)).join(" ");
const bytes = Buffer.from(words);
const kinds = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, deflateRaw: zlib.inflateRawSync };
for (const [kind, back] of Object.entries(kinds)) for (const options of [{}, { level: 1 }, { level: 9, chunkSize: 64 }, { level: 0 }, { strategy: 2 }, { memLevel: 1, windowBits: 9 }]) {
  const packed = zlib[kind + "Sync"](words, options);
  show(\`\${kind} \${JSON.stringify(options)}\`, \`\${back(packed).equals(bytes)}\`);
}
show("small", zlib.deflateSync("hello hello hello").toString("hex"));
show("gzip", zlib.gzipSync("hello hello hello").toString("hex"));
show("unzip", [zlib.unzipSync(zlib.gzipSync("a")), zlib.unzipSync(zlib.deflateSync("b"))].join());
show("members", zlib.gunzipSync(Buffer.concat([zlib.gzipSync("one"), zlib.gzipSync("two"), Buffer.alloc(5)])));
const failing = (name, run) => { try { run(); show(name, "no error"); } catch (error) { show(name, \`\${error.name} \${error.code} \${error.errno} \${error.message}\`); } };
failing("garbage", () => zlib.gunzipSync(Buffer.concat([zlib.gzipSync("one"), Buffer.from("xyz")])));
failing("reject", () => zlib.gunzipSync(Buffer.concat([zlib.gzipSync("one"), Buffer.from("xyz")]), { rejectGarbageAfterEnd: true }));
failing("header", () => zlib.inflateSync(Buffer.from("not deflated")));
failing("one byte", () => zlib.gunzipSync(Buffer.from("x")));
failing("short", () => zlib.inflateSync(zlib.deflateSync(bytes).subarray(0, 100)));
failing("changed", () => { const packed = zlib.deflateSync(bytes); packed[packed.length - 1] ^= 1; zlib.inflateSync(packed); });
failing("length", () => { const packed = zlib.gzipSync(bytes); packed[packed.length - 1] ^= 1; zlib.gunzipSync(packed); });
failing("raw", () => zlib.inflateRawSync(Buffer.from([7, 1, 2])));
failing("too much", () => zlib.inflateSync(zlib.deflateSync(bytes), { maxOutputLength: 100 }));
const dictionary = Buffer.from("alpha beta gamma delta");
for (const kind of ["deflate", "deflateRaw"]) { const packed = zlib[kind + "Sync"]("alpha beta gamma", { dictionary }); show(\`\${kind} dictionary\`, \`\${packed.toString("hex")} \${kinds[kind](packed, { dictionary })}\`); }
failing("no dictionary", () => zlib.inflateSync(zlib.deflateSync("alpha", { dictionary })));
failing("other dictionary", () => zlib.inflateSync(zlib.deflateSync("alpha", { dictionary }), { dictionary: Buffer.from("other") }));
show("crc32", [zlib.crc32("hello"), zlib.crc32(Buffer.from("world"), 7), zlib.crc32("")].join());
show("codes", [zlib.codes.Z_DATA_ERROR, zlib.constants.Z_BEST_COMPRESSION, zlib.constants.BROTLI_PARAM_QUALITY, zlib.constants.Z_MAX_CHUNK].join());
failing("level", () => zlib.createGzip({ level: 20 }));
zlib.gzip(bytes, (error, packed) => {
  show("callback", \`\${error} \${packed.length < bytes.length}\`);
  zlib.gunzip(packed.subarray(0, 50), (error, unpacked) => show("callback short", \`\${error.code} \${unpacked}\`));
});
const back = await promisify(zlib.inflate)(await promisify(zlib.deflate)(bytes));
show("promises", back.equals(bytes));
const pack = zlib.createDeflate(); const unpack = zlib.createInflate(); let got = "";
unpack.setEncoding("utf8").on("data", (part) => { got += part; });
pack.pipe(unpack);
pack.write("first ");
await new Promise((resolve) => pack.flush(resolve));
await new Promise((resolve) => pack.params(9, zlib.constants.Z_DEFAULT_STRATEGY, resolve));
for (let i = 0; i < 20; i++) pack.write(words);
pack.end(" last");
await new Promise((resolve) => unpack.on("end", resolve));
show("stream", \`\${got.length} \${got.slice(0, 12)} \${got.slice(-6)} \${pack.bytesWritten} \${unpack.bytesWritten === 0}\`);
const far = Buffer.from(words.slice(0, 3000) + words.slice(0, 3000));
show("small window", zlib.inflateRawSync(zlib.deflateRawSync(far), { windowBits: 9 }).equals(far));
show("mixed", zlib.unzipSync(Buffer.concat([zlib.gzipSync("a"), zlib.deflateSync("b"), zlib.gzipSync("c")])));
failing("bad distance", () => zlib.inflateRawSync(Buffer.from("4b043e", "hex")));
failing("no codes", () => zlib.inflateRawSync(Buffer.from([5, 0, 0, 0])));
failing("half a header", () => zlib.gunzipSync(Buffer.from([0x1f, 0x8b, 0])));
const again = zlib.createDeflateRaw({ level: 9 }); const packed = []; again.on("data", (part) => packed.push(part));
again.write("lost"); await new Promise((resolve) => again.params(0, 0, resolve)); again.reset(); packed.length = 0;
again.end("a".repeat(2000)); await new Promise((resolve) => again.on("end", resolve));
show("reset", \`\${Buffer.concat(packed).length > 2000} \${zlib.inflateRawSync(Buffer.concat(packed)).length}\`);
const late = zlib.createDeflate(); late.on("error", (error) => show("late", \`\${error.code} \${error.message}\`)).resume();
late.write("first"); late.flush(zlib.constants.Z_FINISH, () => { late.write("second"); late.end(); });
const broken = zlib.createGunzip(); broken.on("error", (error) => show("stream error", \`\${error.code} \${error.message} \${broken.destroyed}\`)); broken.end("nonsense");
`;

it("#9701 a WASI command has the `zlib` of Node", { timeout: 900_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(node.lines.length).toBeGreaterThan(40);
  // An option of the Node whose files js2 ships (24.24), which the Node that runs this may lack.
  const [garbage, others] = [true, false].map((sought) =>
    wasi.lines.filter((line) => line.startsWith("reject:") === sought),
  );
  expect(garbage).toEqual([expect.stringMatching(/^reject: TypeError ERR_TRAILING_JUNK_AFTER_STREAM_END /)]);
  // Byte 9 identifies the compressor's OS. js2 writes Unix (3), while Darwin writes 19.
  const expected = node.lines.filter((line) => !line.startsWith("reject:"));
  expect(others).toEqual(
    expected.map((line) => line.replace(/^(gzip: [0-9a-f]{18})[0-9a-f]{2}/, (_, header) => header + "03")),
  );
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});
