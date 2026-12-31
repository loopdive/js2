// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10768) Node's `console` as a module and for a program that names what js2's own lacks, and the other public modules. */
import { expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const CONSOLE = `
import { Console } from "node:console";
import { Writable } from "node:stream";
console.log("plain", { a: 1 });
console.table([{ a: 1, b: "x" }]);
console.table([[1, 2]], ["0"]);
console.group("G");
console.log("in\\ntwo");
console.warn("w");
console.groupEnd();
console.log("%s:%d %o", "a", 1, [2]);
console.count(), console.count("x"), console.countReset(), console.count();
console.dir({ a: { b: 1 } }, { depth: 0 });
console.assert(1 === 2, "is %s", "wrong");
console.timeLog("none");
console.log(console.log.name, Object.prototype.toString.call(console), globalThis.console === console);
const { log } = console;
log("free", console instanceof Console);
let written = "";
const stdout = new Writable({ write: (chunk, encoding, done) => { written += chunk; done(); } });
const own = new Console({ stdout, inspectOptions: { depth: 0 } });
own.group("g"), own.log({ a: { b: 1 } }), own.groupEnd(), own.error("bad");
console.log(JSON.stringify(written));
`;

const OTHERS = `
import { ReadableStream } from "node:stream/web";
import Readable from "_stream_readable";
import { tap } from "node:test/reporters";
console.log(typeof Readable.from);
for await (const part of new ReadableStream({ start(it) { it.enqueue("a"); it.close(); } })) console.log(part);
const events = [{ type: "test:diagnostic", data: { nesting: 0, message: "tests 2" } }];
for await (const part of tap(events)) console.log(part);
`;

const withoutId = (errors: string): string => errors.replace(/\(node:\d+\)/g, "(node)");

it.each([
  ["console", CONSOLE],
  ["the other modules", OTHERS],
])("prints with %s what Node prints", { timeout: 300_000 }, async (_, program) => {
  const { wasi, node } = await runOnWasiAndNode(program);
  expect(wasi.lines).toEqual(node.lines);
  expect(withoutId(wasi.errors)).toBe(withoutId(node.errors));
});

it("is js2's own in a program that names nothing else of it", () => {
  const files = (text: string) =>
    Object.keys(
      joinNodeModules({ files: { "a.js": text, "b.js": "console.log(1);" } }, { provided: () => undefined }).files,
    );
  expect(files("console.error(1); const all = console;")).toEqual(["a.js", "b.js"]);
  expect(files("console.table([]);")).toContain(moduleFile("console"));
  expect(files("const all = console; all.group();")).toContain(moduleFile("console"));
  expect(files("const console = { table() {} }; console.table();")).toEqual(["a.js", "b.js"]);
});
