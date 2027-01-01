// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) The web streams as globals: Node's classes where a program names one that js2 lacks, and pipes of js2's own. */
import { describe, expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { answersAsNode } from "./helpers/cases-as-node.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
import { Readable } from "node:stream";
const list = async (stream) => { const all = []; for await (const chunk of stream) all.push(chunk); return all; };
const source = (...chunks) => new ReadableStream({ start(it) { for (const chunk of chunks) it.enqueue(chunk); it.close(); } });
const upper = new TransformStream({ transform: (chunk, it) => it.enqueue(chunk.toUpperCase()), flush: (it) => it.enqueue("end") });
console.log((await list(source("a", "b").pipeThrough(upper))).join());
const packed = new Blob(["hello ".repeat(50)]).stream().pipeThrough(new CompressionStream("gzip"));
const plain = packed.pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream());
console.log((await list(plain)).join("").length);
console.log(await new Response(source("x", "y").pipeThrough(new TextEncoderStream())).text());
console.log(globalThis.TransformStream === TransformStream, upper.readable instanceof ReadableStream);
console.log(new ByteLengthQueuingStrategy({ highWaterMark: 3 }).size(new Uint8Array(2)));
console.log(Readable.toWeb(Readable.from(["q"])) instanceof ReadableStream);
console.log(await Readable.fromWeb(source("r")).toArray());
`;

it("prints what Node prints", { timeout: 600_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(wasi.lines).toEqual(node.lines);
  expect(wasi.errors).toBe(node.errors);
});

it("pipes js2's own streams like Node", { timeout: 400_000 }, () =>
  answersAsNode({
    order: `const log = []; const source = new ReadableStream({ start(it) { it.enqueue(1); it.enqueue(2); it.close(); } });
      const target = new WritableStream({ async write(chunk) { await null; log.push(chunk); }, close() { log.push("close"); } });
      const done = source.pipeTo(target); log.push(source.locked, target.locked); await done; return [log, source.locked, target.locked];`,
    source: `const log = []; const source = new ReadableStream({ pull() { throw new RangeError("no"); } });
      const target = new WritableStream({ abort(reason) { log.push(reason.name); } });
      return [await errorOf(() => source.pipeTo(target)), log];`,
    target: `const log = []; const source = new ReadableStream({ pull(it) { it.enqueue(1); }, cancel(reason) { log.push(reason.name); } });
      const target = new WritableStream({ write() { throw new RangeError("no"); } });
      return [await errorOf(() => source.pipeTo(target)), log];`,
    kept: `const log = []; const target = new WritableStream({ write(chunk) { log.push(chunk); }, close() { log.push("close"); } });
      await ReadableStream.from([1, 2]).pipeTo(target, { preventClose: true }); await ReadableStream.from([3]).pipeTo(target); return log;`,
    signal: `const log = []; const stop = new AbortController();
      const source = new ReadableStream({ cancel(reason) { log.push("source " + reason); } });
      const target = new WritableStream({ abort(reason) { log.push("target " + reason); } });
      const done = source.pipeTo(target, { signal: stop.signal }).catch((reason) => log.push("pipe " + reason)); stop.abort("x"); await done; return log.sort();`,
    wrong: `const locked = new ReadableStream(); locked.getReader(); const target = new WritableStream();
      return [await errorOf(() => locked.pipeTo(target)), await errorOf(() => new ReadableStream().pipeTo({})), await errorOf(() => new ReadableStream().pipeThrough({})),
        await errorOf(() => locked.pipeThrough({ readable: locked, writable: target })), target.locked];`,
    body: `async function* parts() { yield new Uint8Array([104]); yield new Uint8Array([105]); }
      const response = new Response(parts()); return [response.body instanceof ReadableStream, await response.text(),
        await errorOf(() => new Request("http://a.b", { method: "POST", body: parts() }))];`,
  }),
);

describe("the choice of the classes", () => {
  const isNodes = (text: string): boolean =>
    LIBRARY_FILE in
    joinNodeModules(
      { files: { "a.ts": text, "b.js": "export const isStream = (it) => it instanceof ReadableStream;" } },
      { provided: () => undefined },
    ).files;

  it.each([
    "new TransformStream();",
    "new globalThis.CompressionStream('gzip');",
    "const { TextDecoderStream: T } = globalThis; new T();",
    "if (typeof TransformStream === 'function') new TransformStream();",
    'import { WritableStream } from "node:stream/web";',
    "export const web = (readable) => readable.constructor.toWeb(readable);",
  ])("takes Node's for %s", (text) => expect(isNodes(text)).toBe(true));

  it.each([
    "new WritableStream();",
    "export const has = typeof TransformStream !== 'undefined';",
    "class TransformStream {} new TransformStream();",
    "export const through = (it: { readonly pair: TransformStream }) => it;",
    'import type { TransformStream } from "node:stream/web"; export let it: TransformStream;',
  ])("takes js2's own for %s", (text) => expect(isNodes(text)).toBe(false));
});
