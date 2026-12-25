// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8916) The ordinary pipeline reads parsed JSON through declared types as node does (`src/checker/parsed-data-types.ts`).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripTypes } from "../src/benchmarks/prepared-compile.js";
import { compile, compileMulti, compileProject } from "../src/index.js";

const PROGRAMS = {
  "values that are not what the type says": `
interface Line { sku: string; qty: number; discount?: number }
const line = JSON.parse('{"sku":"a","qty":null}') as Line;
export const out = [line.discount === undefined, line.qty === null, typeof line.qty, "d " + line.discount + " " + line.qty];`,
  "members the type does not name, and one object under two names": `
interface Config { name: string; port: number; opts?: { deep: number } }
const raw = JSON.parse('{"name":"a","port":80,"extra":[1],"opts":{"deep":1,"more":"m"}}');
const config = raw as Config; config.port = 81;
function load(text: string): Config { return JSON.parse(text); }
const other = load('{"port":"8"}');
export const out = [JSON.stringify(config), Object.keys(config), raw.port, raw === config, other.name === undefined, other.port + 1, "opts" in other];`,
  "a callback with a declared parameter on untyped data": `
interface P { x: number; y: string }
const raw = JSON.parse('[{"x":1,"y":"a"},{"x":2,"y":"b"}]');
const seen: string[] = []; raw.forEach((p: P) => seen.push(p.x + p.y));
function area(p: P): number { return p.x * 3; }
const out1 = [raw.map((p: P) => p.x * 2).join(), raw.find((p: P) => p.y === "b").x, raw.filter((p: P) => p.x > 1).length, area(raw[0]), raw.every(({ x }: P) => x > 0)];
raw.sort((a: P, b: P) => b.x - a.x);
export const out = [seen, out1, raw[0].x];`,
  "generic types, inherited members, library types and maps": `
type Item = { id: number; tags?: string[] };
interface Page<T> { items: T[]; next: string | null }
interface Base { id: number }
interface User extends Base { name: string; age?: number }
class Repo<T> { text: string; constructor(text: string) { this.text = text; } all(): T[] { return JSON.parse(this.text); } }
function parse<T>(text: string): T { return JSON.parse(text) as T; }
const page = JSON.parse('{"items":[{"id":1},{"id":2,"tags":["x"]}],"next":null}') as Page<Item>;
const counts: string[] = []; for (const { id, tags = [] } of page.items) counts.push(id + ":" + tags.length);
const users = new Repo<User>('[{"id":1,"name":"a","age":null},{"id":2}]').all();
const part = parse<Partial<User>>('{"name":"z"}');
const { name, age = 3 } = parse<User>('{"name":"q"}');
const merged: User = { ...users[0]!, name: "m" };
const byId = new Map<number, User>(users.map((u): [number, User] => [u.id, u]));
export const out = [counts, page.next, users.map((u) => u.id + " " + u.name + " " + u.age + " " + (u.age ?? 7)), part.id === undefined, part.name!.toUpperCase(), name + age, JSON.stringify(merged), byId.get(2)!.id * 2];`,
  "objects that the program makes of the same type": `
interface Todo { id: number; title: string; done: boolean }
let todos: Todo[] = JSON.parse('[{"id":1,"title":"a","done":false}]');
function add(title: string): Todo { const t: Todo = { id: todos.length + 1, title, done: false }; todos.push(t); return t; }
add("b"); add("c"); todos = todos.map((t) => (t.id === 2 ? { ...t, done: true } : t));
const first = todos.find((t) => t.title.startsWith("a")); if (first) { first.title += "!"; first.id++; }
export const out = [todos.filter((t) => t.done).map((t) => t.title), todos, todos.reduce((n, t) => n + (t.done ? 1 : 0), 0)];`,
  "a type with methods beside it": `
interface Shape { area(): number }
interface Square { side: number }
class Box implements Shape { side: number; constructor(square: Square) { this.side = square.side; } area(): number { return this.side * this.side; } }
const shapes: Shape[] = [new Box(JSON.parse('{"side":3}'))];
export const out = [shapes[0]!.area()];`,
};
const ANSWER =
  "\nexport function answerLength(): number { return answer.length; }\nexport function answerUnit(i: number): number { return answer.charCodeAt(i); }\n";
const withAnswer = (source: string): string => `${source}\nconst answer: string = JSON.stringify(out);${ANSWER}`;

const byNode = (source: string): string =>
  new Function(`${stripTypes(source).replaceAll("export const", "const")}\nreturn JSON.stringify(out);`)();

async function answerOf(binary: Uint8Array): Promise<string> {
  const wasi = new Proxy({}, { get: () => () => 0 });
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, { wasi_snapshot_preview1: wasi });
  const { _start, answerLength, answerUnit } = instance.exports as Record<string, (at?: number) => number>;
  _start?.();
  return String.fromCharCode(...Array.from({ length: answerLength!() }, (_, at) => answerUnit!(at)));
}

const errorsOf = (errors: readonly { message: string; severity?: string }[]): string[] =>
  errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message);

describe("#8916 typed JSON on the ordinary pipeline", () => {
  for (const target of ["standalone", "wasi"] as const)
    it.each(Object.entries(PROGRAMS))(
      `${target}: %s`,
      async (_, source) => {
        const result = await compile(withAnswer(source), { fileName: "main.ts", target });
        expect(errorsOf(result.errors)).toEqual([]);
        expect(await answerOf(result.binary)).toBe(byNode(source));
      },
      60_000,
    );

  const FILES = {
    "types.ts": `export interface Order { id: number; total?: number }`,
    "main.ts": withAnswer(`import type { Order } from "./types";
const order = JSON.parse('{"id":null,"note":"n"}') as Order;
export const out = [order, order.id === null, order.total === undefined];`),
  };
  const EXPECTED = `[{"id":null,"note":"n"},true,true]`;

  it("reads a type of another file", async () => {
    const result = await compileMulti(FILES, "main.ts", { target: "standalone" });
    expect(errorsOf(result.errors)).toEqual([]);
    expect(await answerOf(result.binary)).toBe(EXPECTED);
  }, 60_000);

  it("reads a type of another file on disk", async () => {
    const directory = mkdtempSync(join(tmpdir(), "typed-json-"));
    try {
      for (const [name, text] of Object.entries(FILES)) writeFileSync(join(directory, name), text);
      const result = await compileProject(join(directory, "main.ts"), { target: "standalone" });
      expect(errorsOf(result.errors)).toEqual([]);
      expect(await answerOf(result.binary)).toBe(EXPECTED);
    } finally {
      rmSync(directory, { recursive: true });
    }
  }, 60_000);

  it("still reports the type errors of the program", async () => {
    const source = `interface A { n: number }
const a = JSON.parse("{}") as A;
export const wrong: string = a.n;`;
    const { errors } = await compile(source, { fileName: "main.ts", target: "standalone" });
    expect(errors.map(({ code, line }) => [code, line])).toContainEqual([2322, 3]);
  });

  it("keeps the fixed layout of types that no parsed value reaches", async () => {
    const own = `interface P { x: number }
export function sum(n: number): number { const ps: P[] = []; for (let i = 0; i < n; i++) ps.push({ x: i }); let s = 0; for (const p of ps) s += p.x; return s; }
const text = "{}";\n`;
    const parses = `const parsed: unknown = JSON.parse(text);\nexport const has = parsed === null;\n`;
    const { wat } = await compile(own + parses, { fileName: "main.ts", target: "standalone" });
    expect(wat).toMatch(/\(type \$P \(struct/);
  });
});
