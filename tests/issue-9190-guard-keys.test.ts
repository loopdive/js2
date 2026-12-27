// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9190) `guardKeys`: `object[key]` finds only what the program stored. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compile,
  compileMulti,
  compileToObject,
  createIncrementalCompiler,
  type CompileOptions,
} from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { HOST_CLOCK } from "./helpers/prepared-stdout.js";

type Api = Record<string, (...args: unknown[]) => unknown>;

/** The keys that the programs spell with a constant of their module, or of another. */
const FILES = { "keys.js": 'export const IMPORTED = ("constructor");' };
const CONSTANTS = 'import { IMPORTED } from "./keys.js"; const CTOR = "constructor", TEXT = "toString", PUSH = "push";';

async function load(source: string, options: CompileOptions): Promise<Api> {
  const result = await compileMulti({ ...FILES, "main.js": source }, "main.js", { allowJs: true, ...options });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, HOST_CLOCK);
  return wrapCompiledExports(result, instance) as Api;
}

/** Bodies of `function (k) { … }`, called with the key; each answers whether the key found nothing. */
const FINDS_NOTHING: Record<string, readonly [key: string, body: string]> = {
  "a constructor": ["constructor", "return ({})[k] === undefined;"],
  "a prototype by its accessor": ["__proto__", "return ({})[k] === undefined;"],
  "a method of an array": ["push", "return [1][k] === undefined;"],
  "a method of a string": ["constructor", 'return "abc"[k] === undefined;'],
  "a method of a number and of a Boolean": ["toString", "return (5)[k] === undefined && true[k] === undefined;"],
  "a method of an error and of a Date": [
    "toString",
    "return new Error()[k] === undefined && new Date(1)[k] === undefined;",
  ],
  "a method of a Map": ["get", "return new Map([[1, 2]])[k] === undefined;"],
  "the constructor of an instance": ["constructor", "class A {} return new A()[k] === undefined;"],
  "the prototype of a function": ["prototype", "function g() {} return g[k] === undefined;"],
  "a method of a function": ["call", "function g() {} return g[k] === undefined;"],
  "a method of a class": ["bind", "class A {} class B extends A {} return B[k] === undefined;"],
  "the prototype of a built-in": ["prototype", "return Array[k] === undefined && Map[k] === undefined;"],
  "a member of a built-in prototype": ["push", "return Array.prototype[k] === undefined;"],
  "a member of the global object": ["Array", "return globalThis[k] === undefined;"],
  "a member of a namespace": ["parse", "return JSON[k] === undefined;"],
  "an object pattern": ["constructor", "const { [k]: found } = {}; return found === undefined;"],
  "a parameter pattern": ["", 'const f = ({ ["con" + "structor"]: found }) => found; return f({}) === undefined;'],
  "an optional chain": ["toString", "const found = ({})?.[k]; return found === undefined;"],
  super: ["constructor", "class A {} class B extends A { m() { return super[k]; } } return new B().m() === undefined;"],
  "an object as a key": ["constructor", "const o = { toString: () => k }; return ({})[o] === undefined;"],
  "an array as a key": ["constructor", "return ({})[[k]] === undefined;"],
  "a proxy without a trap": ["constructor", "return new Proxy({}, {})[k] === undefined;"],
  "an object below a proxy": ["constructor", "return Object.create(new Proxy({}, {}))[k] === undefined;"],
  "a key put together": ["", 'return ({})["con" + "structor"] === undefined && ({})[`__${"proto"}__`] === undefined;'],
  "a text the compiler knows": [
    "",
    'let c = "constructor"; const [d] = ["constructor"]; return ({})[c] === undefined && ({})[d] === undefined;',
  ],
  "a method by a text the compiler knows": [
    "",
    'let q = "push"; const a = [1]; try { a[q](2); } catch { const none = a[q]?.(2), found = a?.[q]; return a.length === 1 && none === undefined && found === undefined; }',
  ],
};

/** The same, but what the program stored must be there. */
const KEEPS: Record<string, readonly [key: string, body: string]> = {
  "an own property": ["a", "return { a: 5 }[k] === 5;"],
  "an own constructor": ["constructor", "return { constructor: 5 }[k] === 5;"],
  "an inherited property": ["a", "return Object.create({ a: 6 })[k] === 6;"],
  "a getter": ["q", "return { z: 4, get q() { return this.z + 1; } }[k] === 5;"],
  "a method of a class": ["m", "class A { m() { return 9; } } class B extends A {} return new B()[k]() === 9;"],
  "a static method": ["s", "class A { static s() { return 4; } } class B extends A {} return B[k]() === 4;"],
  "a method through super": [
    "m",
    "class A { m() { return 3; } } class B extends A { n() { return super[k](); } } return new B().n() === 3;",
  ],
  "the length of an array and a string": ["length", 'return [1, 2][k] === 2 && "abc"[k] === 3;'],
  "an index": ["1", 'return [1, 2][k] === 2 && "abc"[k] === "b" && new Uint8Array([4, 5])[k] === 5;'],
  "the name of a function": ["name", 'function g() {} return g[k] === "g";'],
  "a Symbol": [
    "",
    'const s = Symbol(); const o = { [s]: 1 }; return o[s] === 1 && typeof [][Symbol.iterator] === "function";',
  ],
  "what a trap answers": ["constructor", "return new Proxy({}, { get: () => 8 })[k] === 8;"],
  "what a proxy's target holds": [
    "a",
    "return new Proxy({ a: 3 }, {})[k] === 3 && Object.create(new Proxy({ a: 3 }, {}))[k] === 3;",
  ],
  "a key that the source spells": [
    "",
    'const C = "constructor"; return ({})["constructor"] === Object && ({})[C] === Object && ({}).constructor === Object;',
  ],
  "a key that a constant of the module spells": [
    "",
    'return ({})[CTOR] === Object && ({})?.[CTOR] === Object && ({})[IMPORTED] === Object && ({})[TEXT]() === "[object Object]";',
  ],
  "a method that a constant of the module spells": [
    "",
    "const a = [1]; a[PUSH](2); a[PUSH]?.(3); a?.[PUSH](4); a[PUSH](...[5, 6]); [7].forEach((x) => a[PUSH](x)); return a.length === 7;",
  ],
  "an update by a constant of the module": [
    "",
    'const [o, p, q] = [{}, {}, {}]; o[TEXT] &&= 5; p[TEXT] ??= 5; q[TEXT] += "x"; return o[TEXT] === 5 && Object.keys(p).length === 0 && q[TEXT] !== "undefinedx";',
  ],
  "a method called constructor or prototype": [
    "constructor",
    `class A { [k]() { return 1; } prototype() { return 2; } } const p = ["prototype"][0];
     class B { get [k]() { return 3; } }
     return new A()[k]() === 1 && new A()[p]() === 2 && new B()[k] === 3;`,
  ],
  "a constructor property that the program replaced": [
    "constructor",
    "class A {} A.prototype[k] = 5; return new A()[k] === 5;",
  ],
  "Reflect.get": ["push", "return Reflect.get([1], k) === Array.prototype.push;"],
};

/** A store under a key that the source does not spell makes an ordinary property. */
const STORES: Record<string, readonly [key: string, body: string]> = {
  "__proto__ as an own property": [
    "__proto__",
    "const o = {}; o[k] = { x: 7 }; return o.x === undefined && Object.keys(o).length === 1 && o[k].x === 7;",
  ],
  "__proto__ on a proxy": [
    "__proto__",
    "const o = {}; new Proxy(o, {})[k] = { x: 7 }; return o.x === undefined && Object.keys(o).length === 1;",
  ],
  "__proto__ below a proxy": [
    "__proto__",
    "const o = Object.create(new Proxy({ a: 3 }, {})); o[k] = { x: 7 }; return o.x === undefined && o.a === 3 && Object.keys(o).length === 1;",
  ],
  "__proto__ through super": [
    "__proto__",
    "class A {} class B extends A { s(v) { super[k] = v; } } const b = new B(); b.s({ x: 7 }); return b.x === undefined && Object.keys(b).length === 1;",
  ],
  "__proto__ by a logical assignment": [
    "__proto__",
    "const o = {}; o[k] ??= { x: 7 }; return o.x === undefined && o[k].x === 7;",
  ],
  "a refused __proto__ of a frozen object": [
    "__proto__",
    '"use strict"; const o = Object.freeze({}); try { o[k] = { x: 7 }; } catch (e) { return e instanceof TypeError && o.x === undefined; } return false;',
  ],
  "a count of words": [
    "",
    'const c = {}; for (const w of ["constructor", "x", "constructor"]) c[w] = (c[w] || 0) + 1; return c["constructor"] === 2;',
  ],
  "an update": ["toString", "const o = {}; o[k] = (o[k] || 0) + 1; o[k]++; o[k] += 1; return o[k] === 3;"],
  "a deleted property": ["__proto__", "const o = {}; o[k] = 1; return delete o[k] && Object.keys(o).length === 0;"],
  "a merge of hostile data": [
    "",
    `
    const merge = (a, b) => { for (const k in b) { if (b[k] && typeof b[k] === "object") { if (!a[k]) a[k] = {}; merge(a[k], b[k]); } else a[k] = b[k]; } return a; };
    merge({}, JSON.parse('{"__proto__":{"p":1},"constructor":{"prototype":{"q":1}}}'));
    return ({}).p === undefined && ({}).q === undefined;`,
  ],
  "a refused prototype of a function": [
    "prototype",
    "function A() {} A.prototype.m = () => 1; try { A[k] = { z: 1 }; } catch {} const a = new A(); return a.z === undefined && a.m() === 1;",
  ],
  "a path of hostile data": [
    "",
    `
    const set = (o, path, v) => { const keys = path.split("."); while (keys.length > 1) { const k = keys.shift(); o = o[k] ??= {}; } o[keys[0]] = v; };
    for (const path of ["__proto__.p", "constructor.prototype.p", "toString.p"]) set({}, path, 1);
    return ({}).p === undefined && Object.p === undefined && Object.prototype.toString.p === undefined;`,
  ],
};

/** A program with a proxy or the global object holds every built-in: those share one compile, the others another. */
const HOLDS_ALL = /Proxy|globalThis/;
const PROGRAMS = Object.entries({ ...FINDS_NOTHING, ...KEEPS, ...STORES });
/** In halves: a longer compile keeps the worker from answering the test runner in time. */
const halves = (group: string, programs: typeof PROGRAMS) =>
  [0, 1].map((half) => [`${group}, half ${half + 1}`, programs.filter((_, index) => index % 2 === half)] as const);
const GROUPS = [
  ...halves(
    "",
    PROGRAMS.filter(([, [, body]]) => !HOLDS_ALL.test(body)),
  ),
  ...halves(
    " beside every built-in",
    PROGRAMS.filter(([, [, body]]) => HOLDS_ALL.test(body)),
  ),
];
const CASES = (["standalone", "linear"] as const).flatMap((target) =>
  GROUPS.map(([group, programs]) => [group, target, programs] as const),
);

describe("#9190 guardKeys", () => {
  it.each(CASES)(
    "a computed key%s finds what the program stored, and nothing else: %s",
    async (_group, target, programs) => {
      const functions = programs.map(([, [, body]], index) => `export function p${index}(k) { ${body} }`).join("\n");
      const api = await load(`${CONSTANTS}\n${functions}`, { target, guardKeys: true });
      const answers = programs.map(([name, [key]], index) => {
        try {
          return [name, api[`p${index}`]!(key)];
        } catch (error) {
          return [name, String(error)];
        }
      });
      expect(answers).toEqual(programs.map(([name]) => [name, true]));
    },
    120_000,
  );

  it("changes nothing that is not asked for", async () => {
    const [name, [key, body]] = Object.entries(FINDS_NOTHING)[0]!;
    const api = await load(`export function p(k) { ${body} }`, { ir: true });
    expect([name, api.p!(key)]).toEqual([name, false]);
  });

  it("does not take the type of a built-in for what a guarded key finds", async () => {
    const api = await load(
      'function kind(x) { return x + 1; } export function p() { let s = ""; for (const k in { name: 1 }) s += kind(Array[k]); return s; }',
      { guardKeys: true },
    );
    expect(api.p!()).toBe("NaN");
  });

  it("guards the instances that have a struct (#8948)", async () => {
    // Only a script on its own gets structs. It throws if a key finds what the program did not store.
    const script = `function P(a) { this.a = a; this.list = [1, 2]; }
      P.prototype.get = function (k) { return this[k]; };
      P.prototype.at = function (k) { return this.list[k]; };
      const names = ["constructor", "push", "a", "0"], p = new P(3);
      const found = [p.get(names[0]), p.at(names[1]), p.get(names[2]), p.at(names[3]), p.at(1)];
      if (found.join() !== ",,3,1,2") throw new Error(found.join());`;
    const result = await compile(script, { allowJs: true, fileName: "main.js", guardKeys: true });
    await expect(WebAssembly.instantiate(result.binary as BufferSource, {})).resolves.toBeDefined();
  });

  it("is never left out in silence", async () => {
    const program = "export function p(k) { return ({})[k] === undefined; }";
    // A caller in JavaScript may pass any truthy value.
    const options = {
      guardKeys: 1 as unknown as true,
      ir: false,
      fileName: "main.js",
      allowJs: true,
    } satisfies CompileOptions;
    const compiler = createIncrementalCompiler(options);
    const result = await compiler.compile(program);
    compiler.dispose();
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    expect((wrapCompiledExports(result, instance) as Api).p!("constructor")).toBe(true);
    const single = await compile(program, options);
    const alone = await WebAssembly.instantiate(single.binary as BufferSource, {});
    expect((wrapCompiledExports(single, alone.instance) as Api).p!("constructor")).toBe(true);
    expect((await load(program, options)).p!("constructor")).toBe(true);
    expect(() => compileToObject(program, options)).toThrow("guardKeys");
  });

  it("is the command line's --guard-keys", async () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-guard-keys-"));
    const file = join(directory, "main.js");
    writeFileSync(
      file,
      'export function main() { const k = ["constructor"][0]; return ({})[k] === undefined ? 1 : 2; }',
    );
    const cli = [resolve("src/cli.ts"), file, "-o", directory, "--guard-keys", "--no-optimize"];
    execFileSync(process.execPath, ["--import", "tsx", ...cli], { stdio: "pipe" });
    const { instance } = await WebAssembly.instantiate(readFileSync(join(directory, "main.wasm")), {});
    expect((instance.exports.main as () => number)()).toBe(1);
  }, 120_000);
});
