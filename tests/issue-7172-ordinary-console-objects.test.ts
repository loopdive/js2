// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7172) The ordinary pipeline prints objects and format strings as node does: a program that may print one gets the
// console library as a source prelude (`src/compiler/console-prelude.ts`).
import { format } from "node:util";
import { expect, it } from "vitest";
import { applyConsolePrelude } from "../src/compiler/console-prelude.js";
import { compile, compileMulti, type CompileOptions } from "../src/index.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";

const PROGRAMS = {
  objects: `
class P { constructor() { this.x = 1; this.y = -0; } }
class Q extends P { get z() { return 1; } }
const circular = { a: 1, b: {} }; circular.b.c = circular;
const keyed = [1, , 2]; keyed.foo = "it's";
const bare = Object.create(null); bare.q = 1;
const long = []; for (let i = 0; i < 120; i++) long.push(i * 3);
console.log({ a: 1, b: "x", c: null, d: undefined, e: true }, [], {}, "text", [1.5, -0, NaN]);
console.log([1, [2, [3, [4]]]], { a: { b: { c: { d: 1 } } } });
console.log(new P(), new Q(), () => 1, function foo() {}, circular, keyed, bare);
console.log({ get a() { return 1; }, set a(v) {}, get b() { return 1; } }, ["it's", "a\\nb\\\\", "\\u0001"]);
console.log(long);
console.log({ longkeynumberone: "aaaaaaaaaaaaaaaaaaaaaaaa", longkeynumbertwo: "bbbbbbbbbbbbbbbbbbbbbbbbbb", three: 3 });
console.log(JSON.parse('[{"id":1,"name":"Alice","tags":["a","b"]},{"id":2,"name":"Bob","tags":[],"long key":null}]'));
console.log(Object.entries({ a: 1, b: 2 }), 5n, [5n], null, undefined);`,
  kinds: `
console.log(new Map([["a", 1], [{ k: 1 }, [2]]]), new Set([1, "b"]), new Map(), new Set());
console.log(/a+/gi, new Date(0), new Date(NaN), [new Date(0), /x/]);
console.log(new Number(-0), new Boolean(false), new String("ab"));
[{ id: 1 }, { id: 2 }].forEach(console.log);`,
  formats: `
console.log("%s is %d years and %i, %f", "Bob", 42.5, 42.9, "1.5", { z: [1] });
console.log("%O %j %%", { a: 1 }, { b: [1] });
console.log("%x %s", "a");
console.log("100%", 5);
console.warn(["a", { b: null }]);`,
};
type Program = keyof typeof PROGRAMS;

function printedByNode(source: string): string {
  const lines: string[] = [];
  const print = (...args: unknown[]) => lines.push(`${format(...args)}\n`);
  new Function("console", source)({ log: print, warn: print });
  return lines.join("");
}

/** What a WASI command prints, its two outputs as one text. */
function printedByCommand(binary: Uint8Array): string {
  const chunks: Buffer[] = [];
  const fd_write = (_: number, vectors: number, count: number, written: number): number => {
    const view = new DataView(memory.buffer);
    let total = 0;
    for (let at = vectors; at < vectors + 8 * count; at += 8) {
      const length = view.getUint32(at + 4, true);
      chunks.push(Buffer.from(new Uint8Array(memory.buffer, view.getUint32(at, true), length)));
      total += length;
    }
    view.setUint32(written, total, true);
    return 0;
  };
  const other = new Proxy({ fd_write } as Record<string, unknown>, {
    get: (own, name: string) => own[name] ?? (() => 0),
  });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {
    wasi_snapshot_preview1: other,
  } as WebAssembly.Imports);
  const memory = exports.memory as WebAssembly.Memory;
  (exports._start as () => void)();
  return Buffer.concat(chunks).toString("utf8");
}

async function binaryOf(source: string, options: CompileOptions): Promise<Uint8Array> {
  await yieldToRpc();
  const result = await compile(source, options);
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  return result.binary;
}

it.each<[Program]>([["objects"], ["kinds"], ["formats"]])(
  "prints what node prints: %s",
  async (name) => {
    const binary = await binaryOf(PROGRAMS[name], { target: "standalone", fileName: "main.js" });
    expect(printedBy(binary)).toBe(printedByNode(PROGRAMS[name]));
  },
  120_000,
);

it.each<[Program]>([["objects"], ["kinds"], ["formats"]])(
  "prints what node prints as a WASI command: %s",
  async (name) => {
    const binary = await binaryOf(PROGRAMS[name], { target: "wasi", fileName: "main.js" });
    expect(printedByCommand(binary)).toBe(printedByNode(PROGRAMS[name]));
  },
  120_000,
);

it("prints values whose type only the run knows under WASI", async () => {
  const source = `
const parsed: any = JSON.parse('{"n":1.5}');
const words: any[] = ["b", "a"];
console.log("x" + [1, 2]);
console.log(words.sort().join());
try { throw new Error("boom"); } catch (error: any) { console.log("caught: " + error.message); }
console.log("n " + parsed.n);`;
  const binary = await binaryOf(source, { target: "wasi" });
  expect(printedByCommand(binary)).toBe("x1,2\na,b\ncaught: boom\nn 1.5\n");
}, 120_000);

it("prints objects of declared types and those of other files", async () => {
  await yieldToRpc();
  const files = {
    "main.ts": `
import { users, show } from "./users";
users.push({ id: 2, name: "Bob", tags: ["x"] });
console.log(users);
show(users[0]);`,
    "users.ts": `
export interface User { id: number; name: string; tags?: string[] }
export const users: User[] = JSON.parse('[{"id":1,"name":"Alice"}]');
export function show(user: User): void { console.log("user", user); }`,
  };
  const result = await compileMulti(files, "main.ts", { target: "standalone" });
  expect(result.errors).toEqual([]);
  expect(printedBy(result.binary)).toBe(
    "[ { id: 1, name: 'Alice' }, { id: 2, name: 'Bob', tags: [ 'x' ] } ]\nuser { id: 1, name: 'Alice' }\n",
  );
}, 120_000);

it("adds nothing to a program that prints only primitive values", async () => {
  const binary = await binaryOf(`const n = Date.now(); console.log("n is", n > 0, n * 0);`, { target: "standalone" });
  expect(binary.length).toBeLessThan(150_000);
}, 120_000);

it("reports an error of the program where it stands", async () => {
  const result = await compile(`const a = { b: 1 };\nconsole.log(a);\nconsole.log(a, a.nope);`, {
    target: "standalone",
  });
  expect(result.errors.map(({ line, column }) => [line, column])).toEqual([[3, 18]]);
}, 120_000);

it.each([
  `function f(console: { log(v: object): void }) { console.log({}); }`,
  `console.log = () => {}; console.log({});`,
  `class Map {} console.log({}, new Map());`,
])("leaves a program with a console or built-ins of its own as it is: %s", (source) => {
  expect(applyConsolePrelude(source, "main.ts").source).toBe(source);
});
