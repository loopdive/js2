// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10767, #10862: a native build gets the runtime from objects that clang made for an earlier program.
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeLinked, encodeLinked } from "../src/compiler/linker-library.js";

const emptyModule = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
const CLI = join(import.meta.dirname, "../src/cli.ts");
const NODE = ["--max-old-space-size=6144", "--import", "tsx"];

/** Development builds always link the library, optimized ones on request. */
const BUILDS = [
  ["development", ["-O0"]],
  ["optimized", ["--library-link", "static"]],
] as const;

const linux = describe.skipIf(process.platform !== "linux");

linux.each(BUILDS)("#10767 %s programs on the library's objects", { timeout: 300_000 }, (_kind, choice) => {
  let folder: string;
  const cache = () => join(folder, "cache");

  async function build(source: string, ...more: string[]): Promise<string> {
    const [input, program] = [join(folder, "input.js"), join(folder, "input")];
    writeFileSync(input, source);
    const flags = ["--native", ...choice, "--cache-dir", cache(), "--out", folder, ...more];
    // In a process of its own: a build with the library needs more memory than a test worker has.
    // With the compiler's own checks it would keep no object.
    const env = { ...process.env, JS2WASM_VALIDATE_PREPARED: "0" };
    await promisify(execFile)(process.execPath, [...NODE, CLI, input, ...flags], { env });
    return program;
  }
  const outcome = (program: string, ...args: string[]) => {
    const { stdout, stderr, status } = spawnSync(program, args, { encoding: "utf8" });
    return { stdout, status, complains: stderr !== "" };
  };
  /** The library and its module, which no later build makes again. Beside them lie the objects. */
  const shared = () =>
    ["libraries", "native"].flatMap((kind) =>
      readdirSync(join(cache(), kind), { recursive: true, encoding: "utf8" })
        .map((name) => join(cache(), kind, name))
        .filter((file) => statSync(file).size > 12_000_000)
        .sort(),
    );

  // The first program, which all others get the library's functions from. It counts its stack.
  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "js2-10767-"));
    expect(outcome(await build(`try { console.log({ a: 1 }); } catch {}`))).toEqual({
      stdout: "{ a: 1 }\n",
      status: 0,
      complains: false,
    });
  }, 900_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it.each([
    [
      "classes, generators and errors that pass through the library",
      `class A { #x = 1; get x() { return this.#x; } } function* g() { yield* [1, 2]; }
       const add = (a) => (b) => a + b; console.log(new A().x, [...g()].map(add(2)), new Map([["k", new A()]]).size);
       for (const run of [() => [2, 1].sort(() => { throw new TypeError("sort"); }), () => "a".replace(/a/, () => null.x),
         () => JSON.parse("{"), () => [1].forEach(() => { throw 5; })])
         try { run(); } catch (e) { console.log(e instanceof Error ? e.name : e); }`,
    ],
    [
      "a recursion without end, also through the library",
      `function f(n) { return 1 + f(n + 1); } const map = (a) => a.map(() => map(a)); const o = { get x() { return this.x; } };
       const sort = () => [2, 1].sort(() => sort()); const p = new Proxy({}, { get: (_, k, r) => r[k] });
       for (const run of [() => f(0), () => map([1]), () => o.x, sort, () => p.x])
         try { run(); } catch (e) { console.log(e.name); }
       const walk = (n) => (n ? [n - 1].reduce((a, k) => a + walk(k), 1) : 0); console.log(walk(700), { a: 1 });`,
    ],
    [
      "what asks the system",
      `const { existsSync, readFileSync } = require("node:fs"); process.stdout.write("first\\n");
       console.log({ a: process.argv.length > 0, b: process.env.HOME, c: existsSync("/none"), d: readFileSync("/proc/version", "utf8") });`,
    ],
    [
      "tail calls, later work and an error that nothing catches",
      `"use strict"; const count = (n, a) => (n ? count(n - 1, a + 1) : a); console.log(count(200000, 0) === 200000, { a: 1 });
       (async () => { try { await Promise.reject(new RangeError("no")); } catch (e) { console.log(e.message, [1]); } })();
       setTimeout(() => { console.log(new URL("https://x.example/a?b=1").searchParams.get("b")); throw new Error("last"); }, 1);`,
    ],
  ])("run %s as node does", async (_title, source) => {
    const before = shared();
    // V8 has no tail calls.
    const forNode = source.replaceAll("200000", "2000");
    expect(outcome(await build(source))).toEqual(outcome(process.execPath, "-e", forNode));
    expect(shared()).toEqual(before);
  });

  it("(#10862) run where packages were to be linked and cannot be", async () => {
    const program = await build("console.log({ a: 2 });", "--package-link", "static");
    expect(outcome(program)).toEqual({ stdout: "{ a: 2 }\n", status: 0, complains: false });
  });
});

it("#10767 a damaged file of the library is none", () => {
  const stored = { answers: "a", tags: [], writers: [], added: [null], functions: [] } as never;
  const file = encodeLinked({ module: emptyModule, stored });
  expect(decodeLinked(file)).toEqual({ module: emptyModule, stored });
  const damaged = file.slice();
  damaged[damaged.length - 3]! ^= 1;
  expect(() => decodeLinked(damaged)).toThrow("damaged");
  expect(() => decodeLinked(emptyModule)).toThrow("not a compiled library");
});
