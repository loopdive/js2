// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10363 — Node's own Blob, File and object URLs, with immutable bytes and independent readers.

import { randomBytes } from "node:crypto";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { libraryText, shippedFiles } from "../src/node/library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node/library/shipped-library.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

describe("#10363 choosing Node's Blob implementation", () => {
  const held = (id: string, member: string, ...words: string[]) =>
    shippedFiles(
      SHIPPED_LIBRARY,
      new Map([[id, new Set([member])]]),
      (name) => name === member || words.includes(name),
    );

  it("omits Blob storage for Buffer and Duplex and selects streams on demand", () => {
    for (const [id, member] of [
      ["buffer", "Buffer"],
      ["stream", "Duplex"],
    ] as const) {
      const { files, bindings } = held(id, member, "stream");
      expect(bindings.some(({ name }) => name === "blob")).toBe(false);
      expect(files.some((file) => file.id === "internal/blob" && !file.standIn)).toBe(false);
    }
    const ids = (...words: string[]) => held("buffer", "Blob", ...words).files.map((file) => file.id);
    expect(ids()).not.toContain("internal/webstreams/readablestream");
    expect(ids("stream")).toContain("internal/webstreams/readablestream");
    expect(ids("textStream")).toContain("internal/webstreams/encoding");
  });

  it("loads the class for stream consumers even without a Blob import", () => {
    const { files } = held("stream/consumers", "blob");
    expect(files.find((file) => file.id === "internal/blob")?.standIn).toBe(false);
  });

  it("can construct both classes from a copy of the whole buffer namespace", () => {
    const source = libraryText(SHIPPED_LIBRARY, new Map([["buffer", "all"]]));
    const context = createContext();
    const gaps: string[] = [];
    context.require = runInContext(`(${source})`, context)(gaps, "/");
    const result = runInContext(
      `
      const copy = Object.assign({}, require("buffer"));
      const file = new copy.File([new copy.Blob(["a€"]).slice(1), "!"], "test.txt");
      [file instanceof copy.Blob, file.size, file.name];
    `,
      context,
    );
    expect(result).toEqual([true, 4, "test.txt"]);
    expect(gaps).toEqual([]);
  });

  it("keeps the URL methods when a program inspects the class", () => {
    const { files } = held("url", "URL");
    expect(files.find((file) => file.id === "internal/url")?.text).toContain("installObjectURLMethods");
    expect(files.some(({ id }) => id === "internal/crypto/random")).toBe(false);
    const global = held("internal/url", "revokeObjectURL");
    expect(global.files.find((file) => file.id === "internal/url")?.standIn).toBe(false);
  });
});

it("#10363 isolates registrations and revocation between instances of the same library", () => {
  const uses = new Map([
    ["buffer", new Set(["Blob", "resolveObjectURL"])],
    ["url", new Set(["URL"])],
  ]);
  const source = libraryText(SHIPPED_LIBRARY, uses, (word) =>
    ["URL", "Blob", "createObjectURL", "resolveObjectURL"].includes(word),
  );
  const context = createContext({
    __js2wasm_has_slot: () => false,
    __js2wasm_track_rejections() {},
    __js2wasm_run_jobs() {},
    __js2b_random_bits: () => randomBytes(4).readUInt32LE(),
  });
  const load = runInContext(`(${source})`, context) as (
    gaps: string[],
    cwd: string,
  ) => {
    (id: "buffer"): typeof import("node:buffer");
    (id: "url"): typeof import("node:url");
  };
  const gaps: string[] = [];
  const first = load(gaps, "/");
  const second = load(gaps, "/");
  const { URL } = first("url");
  const { Blob, resolveObjectURL } = first("buffer");
  const id = URL.createObjectURL(new Blob(["test"]));
  expect(id).toMatch(/^blob:nodedata:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(second("buffer").resolveObjectURL(id)).toBeUndefined();
  second("url").URL.revokeObjectURL(id);
  URL.revokeObjectURL(id + ":extra");
  expect(resolveObjectURL(id)?.size).toBe(4);
  URL.revokeObjectURL(id + "#fragment");
  URL.revokeObjectURL(id);
  expect(resolveObjectURL(id)).toBeUndefined();
  expect(resolveObjectURL("not a url")).toBeUndefined();
  expect(() => Reflect.apply(URL.createObjectURL, URL, [{}])).toThrow(
    expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }),
  );
  expect(() => Reflect.apply(URL.revokeObjectURL, URL, [])).toThrow(
    expect.objectContaining({ code: "ERR_MISSING_ARGS" }),
  );
  expect(gaps).toEqual([]);
});

// Output from the library pin, Node v24.24.0. Some later Node versions lack textStream().
const MEMORY = `
import { Blob, Buffer, File, resolveObjectURL } from "node:buffer";
import { arrayBuffer, blob, buffer, bytes as consumeBytes, json, text as consumeText } from "node:stream/consumers";
import { URL } from "node:url";

async function run() {
  const view = new Uint8Array([0, 65, 66, 67, 0]);
  const b = new Blob([new DataView(view.buffer, 1, 3), "€", new Blob([Buffer.from("DE"), "F"])], { type: "TEXT/PLAIN" });
  view.fill(0);
  console.log(b.size, b.type, await b.text());
  const file = new File([b.slice(1, -1), "!"], "a.txt", { type: "X/Y", lastModified: 123 });
  const bytes = await file.bytes();
  bytes.fill(0);
  console.log(file.name, file.type, file.lastModified, file instanceof Blob, await file.text());
  console.log((await b.slice(2, 7).slice(-3).bytes()).join(","), (await new Blob().arrayBuffer()).byteLength);

  const id = URL.createObjectURL(file);
  const stored = resolveObjectURL(id + "#keep");
  console.log(id.startsWith("blob:nodedata:"), stored.size, stored.type, stored.constructor === Blob);
  URL.revokeObjectURL(id + "?forget");
  console.log(resolveObjectURL(id) === undefined, await stored.text());

  const parts = new Blob(["A", new Blob(["B", "C"]), "", "💡"]);
  const stream = parts.stream().getReader();
  const byob = parts.stream().getReader({ mode: "byob" });
  const chunks = [];
  for (let item = await stream.read(); !item.done; item = await stream.read()) chunks.push(item.value.join(","));
  console.log("stream", chunks.join("/"));
  const read = () => byob.read(new Uint8Array(new ArrayBuffer(4), 1, 2));
  const result = [];
  for (let item = await read(); !item.done; item = await read()) result.push(item.value.join(","));
  console.log("byob", result.join("/"));
  const reader = new Blob([parts.slice(0, 5), parts.slice(5)]).textStream().getReader();
  let text = "";
  for (let item = await reader.read(); !item.done; item = await reader.read()) text += item.value;
  console.log("text", text);

  const chunksOfEuro = ["B", new Uint8Array([0xe2, 0x82]), new Uint8Array([0xac, 0x21])];
  const consumed = await blob(chunksOfEuro);
  console.log(consumed instanceof Blob, consumed.size, await consumeText(consumed.stream()));
  console.log((await arrayBuffer(chunksOfEuro)).byteLength, (await buffer(chunksOfEuro)).toString("hex"));
  console.log((await consumeBytes(chunksOfEuro)).join(","), (await json(['{"x":', '42}'])).x);
}
run().catch(e => console.log("caught", e.code, e.message));
`;

it(
  "#10363 reads copied views, slices, object URLs and a split UTF-8 character in Wasm",
  { timeout: 1_200_000 },
  async () => {
    expect(await runOnIrPath(MEMORY)).toEqual({
      printed: `9 text/plain ABC€DEF
a.txt x/y 123 true BC€DE!
130,172,68 0
true 8 x/y true
true BC€DE!
stream 65/66/67/240,159,146,161
byob 65/66/67/240,159/146,161
text ABC💡
true 5 B€!
5 42e282ac21
66,226,130,172,33 42
`,
      errors: [],
    });
  },
);

const DISK = `
import { openAsBlob, writeFileSync, unlinkSync } from "node:fs";
import { Blob } from "node:buffer";

async function run() {
  const path = "./blob.txt";
  writeFileSync(path, "a".repeat(65535) + "bc" + "d".repeat(65536));
  const file = await openAsBlob(path, { type: "text/plain" });
  const slice = file.slice(65531, 65540).slice(2, -1);
  console.log(file.size, file.type, await new Blob(["[", slice, "]"]).text(), (await file.bytes()).length);
  const reader = file.stream().getReader();
  const first = await reader.read();
  console.log(first.value.length > 0 && first.value.length < file.size);
  writeFileSync(path, "");
  try { await reader.read(); } catch (e) { console.log("during", e.name); }
  try { await file.text(); } catch (e) { console.log("after", e.name); }
  const empty = await openAsBlob(path);
  console.log(empty.size, (await empty.bytes()).length);
  writeFileSync(path, "changed");
  try { await new Blob([empty]).text(); } catch (e) { console.log("empty", e.name); }
  console.log((await empty.slice().bytes()).length);
  unlinkSync(path);
  try { await openAsBlob(path); } catch (e) { console.log("missing", e.code, e.syscall, e.path); }
  console.log("done");
}
run().catch(e => console.log("caught", e.code, e.message));
`;

it("#10363 reads slices on WASI and checks the file for changes before each pull", { timeout: 1_200_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(DISK);
  // Node v25.9.0 reports ERR_INVALID_ARG_VALUE here. The pin reports the underlying stat error.
  expect(wasi.lines).toEqual([
    "131073 text/plain [aabcdd] 131073",
    "true",
    "during NotReadableError",
    "after NotReadableError",
    "0 0",
    "empty NotReadableError",
    "0",
    "missing ENOENT stat ./blob.txt",
    "done",
    "",
  ]);
  expect(wasi.lines.slice(0, 7)).toEqual(node.lines.slice(0, 7));
});
