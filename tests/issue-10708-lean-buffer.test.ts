// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10708: js2's lean `Buffer` gives what Node's gives, and a server gets it where it uses nothing beyond it. */
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { providedModule } from "../src/ir-option/system-program.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import type { NodeImportOptions } from "../src/node-library/shipped-modules.js";
import { LIBRARY_FILE, moduleFile } from "../src/shared/contracts/node-library-files.js";
import { LeanBuffer } from "./helpers/lean-http.js";

/** Node 25 decodes base64 with the low bytes of its first two units, Node 24 passes over them as over all other characters. */
const HALVES = "𝄞x";
const TEXTS = [
  "",
  "a",
  "abc",
  "äé€",
  HALVES,
  "\ud800x\udc00",
  "48656c6C6f",
  "4x5",
  "abc0",
  "SGk_-w==",
  "SGk/+w",
  "=a",
  "\xff\0ÿ",
];
const ENCODINGS = [
  undefined,
  "utf8",
  "UTF-8",
  "latin1",
  "binary",
  "ascii",
  "hex",
  "base64",
  "base64url",
  "ucs2",
  "utf-16le",
];
const NUMBERS = [undefined, 0, 1, 2, 3, 5, 100, -1, -2, -100, 1.5, NaN, Infinity, "1", null];

/** What `run` gives with one class, as a text that says all of it. */
function outcome(run: (B: typeof Buffer) => unknown, B: typeof Buffer): string {
  const told = (value: unknown): string => {
    if (value instanceof Uint8Array) return `${value instanceof B ? "Buffer" : "bytes"} ${[...value].join()}`;
    return Array.isArray(value) ? `[${value.map(told).join("; ")}]` : inspect(value);
  };
  try {
    return told(run(B));
  } catch (error) {
    const { name, code, message } = error as NodeJS.ErrnoException;
    // The text of this one shows the value as `util.inspect` does.
    return `${name} ${code} ${code === "ERR_INVALID_ARG_VALUE" ? "" : message}`;
  }
}
/** `bytes` after `change`. */
function changed<T>(bytes: T, change: (bytes: any) => unknown): T {
  change(bytes);
  return bytes;
}
const expectSame = (what: string, run: (B: any) => unknown): void =>
  expect(`${what}: ${outcome(run, LeanBuffer)}`).toBe(`${what}: ${outcome(run, Buffer)}`);

describe("#10708 the lean `Buffer` beside Node's", () => {
  it("codes texts", () => {
    for (const text of TEXTS)
      for (const encoding of ENCODINGS) {
        if (text === HALVES && encoding?.startsWith("base64")) continue;
        const what = `${JSON.stringify(text)} ${encoding}`;
        expectSame(`from ${what}`, (B) => B.from(text, encoding));
        expectSame(`byteLength ${what}`, (B) => B.byteLength(text, encoding));
        expectSame(`toString ${what}`, (B) => B.from(text).toString(encoding));
        expectSame(`write ${what}`, (B) => [5, 1].map((size) => [B.alloc(8).write(text, 1, size, encoding), size]));
        expectSame(`written ${what}`, (B) => changed(B.alloc(4, 7), (bytes) => bytes.write(text, encoding)));
        expectSame(`fill ${what}`, (B) => B.alloc(7, text, encoding));
        // Node itself ends at half a character.
        for (const needle of ["c", "€", "", text.slice(1, 3).toWellFormed()]) {
          expectSame(`indexOf ${what} ${needle}`, (B) => B.from(text + text, "utf16le").indexOf(needle, 0, encoding));
          expectSame(`lastIndexOf ${what} ${needle}`, (B) => B.from(text + text).lastIndexOf(needle, encoding));
        }
      }
  });

  it("takes any numbers for places", () => {
    for (const start of NUMBERS)
      for (const end of NUMBERS) {
        const calls: Record<string, (bytes: any, B: any) => unknown> = {
          toString: (bytes) => bytes.toString("latin1", start, end),
          slice: (bytes) => bytes.slice(start, end),
          subarray: (bytes) => bytes.subarray(start, end),
          fill: (bytes) => bytes.fill(9, start, end),
          fillText: (bytes) => bytes.fill("xy", start, end),
          write: (bytes) => [bytes.write("é€", start, end), bytes],
          copy: (bytes, B) => ((to) => [bytes.copy(to, start, end), to])(B.alloc(4)),
          copySelf: (bytes) => [bytes.copy(bytes, 1, start, end), bytes],
          fillSelf: (bytes) => bytes.fill(bytes.subarray(0, 3), start, end),
          copyTo: (bytes, B) => ((to) => [bytes.copy(to, 1, start, end), to])(B.alloc(4)),
          compare: (bytes, B) => bytes.compare(B.from("bcd"), start, end),
          compareOwn: (bytes, B) => bytes.compare(B.from("bcd"), 0, 3, start, end),
          indexOf: (bytes) => [bytes.indexOf("c", start), bytes.indexOf(99, start), bytes.lastIndexOf("c", start)],
          concat: (_, B) => B.concat([B.from("ab"), B.from("cde")], start),
          alloc: (_, B) => (start === 100 ? 0 : B.alloc(start, end)),
        };
        for (const [name, call] of Object.entries(calls))
          expectSame(`${name} ${inspect(start)} ${inspect(end)}`, (B) => call(B.from("abcabc"), B));
      }
  });

  it("takes values of any kind", () => {
    const values: unknown[] = [
      undefined,
      null,
      5,
      "abc",
      5n,
      Symbol("s"),
      true,
      {},
      [],
      [1, 300, -1, "7", {}],
      () => 1,
      new Date(5),
      new Uint8Array([1, 2]),
      new Uint16Array([1, 500]),
      new Uint8Array([1, 2, 3]).buffer,
      new DataView(new ArrayBuffer(3)),
      new String("é"),
      { length: 2, 0: 5 },
      { length: "2" },
      { type: "Buffer", data: [1, 2] },
      { valueOf: () => "vv" },
      { [Symbol.toPrimitive]: () => "pp" },
      "a text that is longer than what an error shows of it",
      new Map(),
    ];
    for (const value of values) {
      const calls: Record<string, (B: any) => unknown> = {
        from: (B) => B.from(value),
        byteLength: (B) => B.byteLength(value),
        concat: (B) => B.concat(value),
        concatOf: (B) => B.concat([value]),
        compare: (B) => B.compare(value, B.from("a")),
        equals: (B) => B.from("a").equals(value),
        alloc: (B) => B.alloc(value),
        filled: (B) => B.alloc(4, value),
        encoded: (B) => B.alloc(4).fill("x", 0, 2, value),
        none: (B) => B.concat([], value),
        isBuffer: (B) => [B.isBuffer(value), B.isEncoding(value)],
        write: (B) => B.alloc(4).write(value),
      };
      for (const [name, call] of Object.entries(calls)) expectSame(`${name} ${inspect(value)}`, call);
    }
  });

  it("is what it is in other places", () => {
    const calls: Record<string, (B: any) => unknown> = {
      json: (B) => JSON.stringify({ a: B.from("ab"), b: B.alloc(0) }),
      shown: (B) => [0, 1, 50, 51, 60].map((size) => inspect(B.alloc(size, "ab")) + String(B.alloc(size, "ab"))),
      species: (B) => [B.from("ab").map((byte: number) => byte + 1), B.from("ab").filter(() => false)],
      memory: (B) => changed(B.from("xyz"), (bytes) => bytes.slice(1).set([65])),
      onBuffer: (B) => {
        const { buffer } = new Uint8Array([1, 2, 3, 4]);
        return [
          B.from(buffer, 1),
          B.from(buffer, 1, 2),
          B.from(buffer, "x"),
          B.from(buffer, 4),
          B.from(buffer).buffer === buffer,
        ];
      },
      beyond: (B) => B.from(new ArrayBuffer(2), 3),
      tooLong: (B) => B.from(new ArrayBuffer(2), 1, 2),
      of: (B) => B.of(1, 2, 300),
      unknown: (B) => B.from("a", "nope"),
      unknownToo: (B) => B.from("a").toString("nope"),
      old: (B) => [B.from("abc").parent instanceof ArrayBuffer, B.from(new ArrayBuffer(3), 2).offset],
      find: (B) => [B.from("abab").includes("ba"), B.from("abab").indexOf(B.from("ab"), 1), B.from("a").includes("")],
    };
    for (const [name, call] of Object.entries(calls)) expectSame(name, call);
  });
});

const server = `import { createServer } from "node:http"; createServer(f);`;
const filesOf = (text: string): string[] =>
  Object.keys(joinNodeModules({ files: { "a.ts": text } }, { provided: providedModule }).files);

describe("#10708 which `Buffer` a server gets", () => {
  it.each([
    "Buffer.concat(parts).toString();",
    "Buffer.byteLength(text);",
    'import { Buffer } from "node:buffer"; Buffer.from(x);',
    'import buffer from "node:buffer"; buffer.Buffer.from(x);',
    'if (typeof Buffer !== "undefined" && part instanceof Buffer) part.toString("base64");',
    "function f(part: Buffer): Buffer[] { return [part]; }",
    'request.on("data", (part) => parts.push(part));',
    "for await (const part of request) console.log(part);",
    "parts.filter(Buffer.isBuffer);",
    'import { Buffer, type Blob } from "node:buffer"; Buffer.from(x);',
  ])("the lean one for %s", (text) => {
    expect(filesOf(`${server} ${text}`)).toContain(moduleFile("lean/buffer"));
    expect(filesOf(`${server} ${text}`)).not.toContain(LIBRARY_FILE);
  });
  it.each([
    "new Buffer(5);",
    "Buffer(5);",
    "class Own extends Buffer {}",
    "const Bytes = Buffer;",
    "const { from } = Buffer;",
    "const { Buffer: Bytes } = buffer;",
    "Buffer.poolSize;",
    "Buffer[name]();",
    "globalThis.Buffer.from(x);",
    'import { Buffer as Bytes } from "node:buffer"; Bytes.from(x);',
    'import { kMaxLength } from "node:buffer"; print(kMaxLength);',
    'import * as buffer from "node:buffer"; print(buffer);',
    'request.on("data", (part) => part.readUInt8(0));',
    'request.on("data", (part) => part["swap16"]());',
    'request.on("data", (part) => part["readUInt" + (8 * 2) + "LE"](0));',
    "request.on('data', (part) => part[`writeInt${32}LE`](0));",
    "request.on('data', (part) => part[`read${type}`](0));",
    'request.on("data", (part) => part["write" + type](0));',
    'request.on("data", (part) => part[read + "UInt32LE"](0));',
    'request.on("data", ({ readUInt8 }) => print(readUInt8));',
    'request.on("data", (part) => new part.constructor("abc"));',
    'import url from "node:url"; url.fileURLToPathBuffer("file:///a");',
    "part.utf8Slice(0);",
  ])("Node's for %s", (text) => expect(filesOf(`${server} ${text}`)).not.toContain(moduleFile("lean/buffer")));
});

describe("#10805 a program with `http`", () => {
  const filesWith = (options: NodeImportOptions, others: Record<string, string> = {}) =>
    Object.keys(joinNodeModules({ files: { "./a.ts": server, ...others } }, options).files);

  it("may have data beside it", () => {
    const loader = 'let value; export const __cjs_load = () => (value ??= JSON.parse("[1]"));';
    expect(filesWith({ provided: providedModule }, { "./data.json": loader })).toContain(moduleFile("lean/http"));
  });

  it("has Node's server where it has no system", () => {
    const files = filesWith({ isForNode: true });
    expect(files).toContain(LIBRARY_FILE);
    expect(files).not.toContain(moduleFile("lean/http"));
  });
});
