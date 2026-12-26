// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9262) `freezeBuiltIns`: no code of a program can change a built-in. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { HOST_CLOCK } from "./helpers/prepared-stdout.js";

type Api = Record<string, () => unknown>;

async function load(files: string | Record<string, string>, options: CompileOptions): Promise<Api> {
  const graph = typeof files === "string" ? { "main.js": files } : files;
  const result = await compileMulti(graph, "main.js", { allowJs: true, ...options });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, HOST_CLOCK);
  return wrapCompiledExports(result, instance) as Api;
}

/** Strict statements that change a built-in; frozen, each throws a TypeError. */
const CHANGES: Record<string, string> = {
  "a new property of Array.prototype": "Array.prototype.last = 1;",
  "a new property of Object.prototype": "Object.prototype.admin = true;",
  "a method of a prototype": "Array.prototype.push = () => 7;",
  "a method of a constructor": "Object.keys = () => 7;",
  "a function of a namespace": "Math.floor = () => 7; JSON.parse = () => 7;",
  "a property of a built-in method": "Array.prototype.map.extra = 1;",
  "a property of a function from a library": "Iterator.zip.extra = 1;",
  "a method of functions": "Function.prototype.call = () => 7;",
  "a method of promises": "Promise.prototype.then = () => 7;",
  "a symbol key": "Array.prototype[Symbol.iterator] = 1;",
  "an index": "Array.prototype[0] = 1;",
  "the length of Array.prototype": "Array.prototype.length = 3;",
  "a method that changes its receiver": "Array.prototype.push(1);",
  "a method on another receiver": "Array.prototype.push.call(Object.prototype, 1);",
  "a delete": "delete Array.prototype.push;",
  "a define": 'Object.defineProperty(Array.prototype, "last", { value: 1 });',
  "a redefine": 'Object.defineProperty(Array.prototype, "push", { value: 1 });',
  "a getter": 'Object.defineProperty(Object.prototype, "admin", { get: () => 1 });',
  "a legacy getter": 'Object.prototype.__defineGetter__("admin", () => 1);',
  "a copy": "Object.assign(Function.prototype, { call: 1 });",
  "a pattern": "({ a: Array.prototype.last } = { a: 1 });",
  "a prototype": "Object.setPrototypeOf(Array.prototype, { last: 1 });",
  "the prototype found by a key": 'const o = {}, c = "constructor"; o[c].prototype["admin"] = true;',
  "the prototype of iterators": "Object.getPrototypeOf([][Symbol.iterator]()).next = 1;",
  "the prototype of generators": "Object.getPrototypeOf(function* () {}).prototype.next = 1;",
  "the prototype of typed arrays": "Object.getPrototypeOf(Uint8Array).prototype.fill = 1;",
  "a method of regular expressions": "RegExp.prototype.exec = 1;",
  "the names a with statement skips": "Array.prototype[Symbol.unscopables].last = 1;",
  "a proxy of a built-in": "new Proxy(Array.prototype, {}).last = 1;",
  "a global": "globalThis.Map = 1;",
  "a deleted global": "delete globalThis.Map;",
};

/** Bodies that the option leaves as they are: each answers true with and without it. */
const STAYS: Record<string, string> = {
  "an own method of a built-in's name": 'const o = {}; o.toString = () => "own"; return String(o) === "own";',
  "an own constructor": "const o = {}; o.constructor = 5; return o.constructor === 5 && Object.keys(o).length === 1;",
  "the name of an error class":
    'class E extends Error { constructor(m) { super(m); this.name = "E"; } } return String(new E("x")) === "E: x";',
  "the name of an error": 'const e = new Error("x"); e.name = "N"; return String(e) === "N: x";',
  "a prototype below a built-in":
    'function E() {} E.prototype = Object.create(Error.prototype); E.prototype.constructor = E; E.prototype.name = "E";' +
    'E.prototype.toString = function () { return this.name; }; return String(new E()) === "E";',
  "a subclass of Array": "class A extends Array {} const a = new A(); a.push(4); a.at = 1; return a.length === 1;",
  "an own method of an array": "const a = [1]; a.map = () => 2; a.length = 0; return a.map() === 2;",
  "Reflect.set on a program's object": 'const o = {}; return Reflect.set(o, "valueOf", 4) && o.valueOf === 4;',
  "Reflect.set for another receiver":
    'const o = {}; return Reflect.set(Object.prototype, "toString", 5, o) && Reflect.set({}, "valueOf", 4, o) &&' +
    "o.toString + o.valueOf === 9;",
  "a proxy": "const o = {}; new Proxy(o, {}).toString = 5; return o.toString === 5;",
  "a proxy of an array": "const a = []; new Proxy(a, {}).map = 5; return a.map === 5;",
  "a copy into a proxy": "const o = {}; Object.assign(new Proxy(o, {}), { valueOf: 1 }); return o.valueOf === 1;",
  "an object below a proxy of a built-in":
    'const o = Object.create(new Proxy(Array.prototype, {})); o.push = 5; return Object.hasOwn(o, "push");',
  "a super property":
    'class E extends Error { constructor() { super(); super.name = "E"; } } return new E().name === "E";',
  "a super property of Object.prototype":
    'class A { m() { super.toString = () => "own"; } } const a = new A(); a.m(); return String(a) === "own";',
  "a program's prototype": "class A {} A.prototype.m = () => 3; return new A().m() === 3;",
  "a property that was read-only before":
    "const m = new Map(), t = Symbol.toStringTag; try { m[t] = 1; } catch { return !Object.hasOwn(m, t); } return false;",
  "a new global": "globalThis.mine = 5; return globalThis.mine === 5;",
  "a define that changes nothing":
    'const push = Array.prototype.push; Object.defineProperty(Array.prototype, "push", { value: push }); return true;',
};

const cases = (prefix: string, bodies: Record<string, string>, body: (text: string) => string): string =>
  Object.values(bodies)
    .map((text, index) => `export function ${prefix}${index}() { ${body(text)} }`)
    .join("\n");
const answers = (api: Api, prefix: string, bodies: Record<string, string>): Record<string, unknown> =>
  Object.fromEntries(Object.keys(bodies).map((name, index) => [name, api[`${prefix}${index}`]!()]));
const all = (bodies: Record<string, string>, answer: unknown) =>
  Object.fromEntries(Object.keys(bodies).map((name) => [name, answer]));

const WRITE = 'let r = "changed"; try { Array.prototype.last = 1; } catch (e) { r = e.name; }';

describe.each(["standalone", "linear"] as const)("#9262 freezeBuiltIns on %s", (target) => {
  it("refuses every change of a built-in", async () => {
    const attempt = (text: string) => `try { ${text} } catch (e) { return e.name; } return "changed";`;
    const api = await load(cases("f", CHANGES, attempt), { target, freezeBuiltIns: true });
    expect(answers(api, "f", CHANGES)).toEqual(all(CHANGES, "TypeError"));
  }, 120_000);

  it.each([{ ir: true }, { freezeBuiltIns: true }] as const)(
    "leaves the program's own objects alone: %o",
    async (option) => {
      const source = cases("f", STAYS, (text) => `const stays = () => { ${text} }; return stays() ? "true" : "false";`);
      expect(answers(await load(source, { target, ...option }), "f", STAYS)).toEqual(all(STAYS, "true"));
    },
    120_000,
  );

  it("answers questions about integrity, and Reflect without an exception", async () => {
    const api = await load(
      `export const frozen = () => [Array.prototype, Object.prototype, Array, Math].map((o) => Object.isFrozen(o)).join();
       export const freeze = () => [Object.freeze(Object.prototype) === Object.prototype, Object.isExtensible(Map)].join();
       export const push = () => JSON.stringify(Object.getOwnPropertyDescriptor(Array.prototype, "push"));
       export const reflect = () => [Reflect.set(Array.prototype, "last", 1), Reflect.set({}, "last", 1, Array.prototype),
         Reflect.defineProperty(Array.prototype, "last", { value: 1 }), Reflect.deleteProperty(Array.prototype, "push"),
         Reflect.setPrototypeOf(Map.prototype, null)].join();`,
      { target, freezeBuiltIns: true },
    );
    expect(api.frozen!()).toBe("true,true,true,true");
    expect(api.freeze!()).toBe("true,false");
    expect(api.push!()).toBe('{"writable":false,"enumerable":false,"configurable":false}');
    expect(api.reflect!()).toBe("false,false,false,false,false");
  }, 120_000);

  it("freezes before the first module of the program runs, and also where the entry has no code of its own", async () => {
    const first = await load(
      {
        "first.js": `${WRITE} export const first = r;`,
        "main.js": 'import { first } from "./first.js"; export const f = () => first;',
      },
      { target, freezeBuiltIns: true },
    );
    expect(first.f!()).toBe("TypeError");
    const idle = await load(`export function f() { ${WRITE} return r; }`, { target, freezeBuiltIns: true });
    expect(idle.f!()).toBe("TypeError");
  }, 120_000);
});

/** Strict statements that change what the timer library, JavaScript of the compiler's, made. */
const TIMER_CHANGES: Record<string, string> = {
  "a global": "globalThis.setTimeout = 1;",
  "a property of a function": "setTimeout.call = 1;",
  "a delete": "delete setInterval.name;",
  "the prototype of a function": "Object.setPrototypeOf(clearTimeout, {});",
  "the prototype all timers share": "Object.getPrototypeOf(setTimeout(() => {}, 1)).close = 1;",
  "a method all timers share": "setTimeout(() => {}, 1).unref.last = 1;",
  "the class of timers": "setTimeout(() => {}, 1).constructor.last = 1;",
};

/** And what the libraries of the other globals made. `timeOrigin` comes from a library that adds to another's object. */
const LIBRARY_CHANGES: Record<string, string> = {
  "a class": "URL.last = 1;",
  "a method of its instances": "URL.prototype.toString = 1;",
  "what a method of its instances holds": "Headers.prototype.get.last = 1;",
  "a class it extends": "Object.getPrototypeOf(CustomEvent.prototype).last = 1;",
  "the clock": "performance.timeOrigin; performance.now = 1;",
  "the decoder of texts": "TextDecoder.prototype.decode = 1;",
};

describe("#9262 the option", () => {
  const source = `export function f() { ${WRITE} return r; }`;

  it("reaches every way to compile, or is refused", async () => {
    const run = async (result: Awaited<ReturnType<typeof compile>>) => {
      expect(result.success).toBe(true);
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
      return (wrapCompiledExports(result, instance) as Api).f!();
    };
    const js = { fileName: "main.js", allowJs: true } as const;
    expect(await run(await compile(source, { ...js, freezeBuiltIns: true }))).toBe("TypeError");
    expect(await run(await compile(source, { ...js, ir: true }))).toBe("changed");
    expect(await run(await createIncrementalCompiler({ freezeBuiltIns: true }).compile(source, js))).toBe("TypeError");
    expect(() => compileToObject(source, { freezeBuiltIns: true })).toThrow(/freezeBuiltIns/);
  }, 120_000);

  it("freezes what the timer library made, after it made it", async () => {
    const attempt = (text: string) => `try { ${text} } catch (e) { return e.name; } return "changed";`;
    const api = await load(
      `${cases("f", TIMER_CHANGES, attempt)}
       export const own = () => { const t = setTimeout(() => {}, 1); clearTimeout(t); t.mine = 1; return typeof t.mine; };`,
      { freezeBuiltIns: true, ir: true },
    );
    expect(answers(api, "f", TIMER_CHANGES)).toEqual(all(TIMER_CHANGES, "TypeError"));
    expect(api.own!()).toBe("number");
  }, 120_000);

  it("freezes what the libraries of the web classes, of the time and of texts made", async () => {
    const attempt = (text: string) => `try { ${text} } catch (e) { return e.name; } return "changed";`;
    // With the compiler's self-checks these libraries take over a minute.
    const checksItself = preparedValidationEnabled();
    setPreparedValidation(false);
    try {
      const api = await load(cases("f", LIBRARY_CHANGES, attempt), { freezeBuiltIns: true, ir: true });
      expect(answers(api, "f", LIBRARY_CHANGES)).toEqual(all(LIBRARY_CHANGES, "TypeError"));
    } finally {
      setPreparedValidation(checksItself);
    }
  }, 120_000);

  it("freezes the methods of a console that prints objects", async () => {
    const change = `console.log({ a: 1 }); try { console.log.last = 1; } catch (e) { return e.name; } return "changed";`;
    expect((await load(`export function f() { ${change} }`, { freezeBuiltIns: true })).f!()).toBe("TypeError");
  }, 120_000);

  it("is a flag of the command line", async () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-9262-"));
    try {
      // The program holds its file's name, in the error of a built-in it cannot call.
      const fileName = join(directory, "main.js");
      writeFileSync(fileName, source);
      const cli = [resolve("src/cli.ts"), fileName, "--freeze-built-ins", "--no-optimize", "-o", directory];
      execFileSync(process.execPath, ["--import", "tsx", ...cli], { stdio: "pipe" });
      const same = await compile(source, { fileName, allowJs: true, freezeBuiltIns: true });
      expect(readFileSync(join(directory, "main.wasm")).length).toBe(same.binary.length);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);
});
