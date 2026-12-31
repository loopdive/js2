// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateProject } from "./helpers/instantiate-project.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";

describe("direct backreferences", () => {
  it("compares captures at the current position, including after a retry", () => {
    const literals = [
      /(a+)b\1/,
      /(ab|a)\1b/,
      /(a)?b\1c/,
      /\1(a)/,
      /(a\1)/,
      /()\1/,
      /(.)\1/,
      /(..)\1/,
      /(?<part>a+)b\k<part>/,
      /(a|(b))*!\2/,
      /^(a*)\1$/,
      /(?:(a)|b)\1z/,
      /(a+)\1+c/,
    ];
    const patterns = nativeRegExpSearches(literals.map(({ source }) => ({ pattern: source, flags: "" })));
    for (const pattern of patterns) {
      expect(pattern.direct, pattern.pattern).toBe(true);
      for (const input of [
        "",
        "bc",
        "a",
        "aac",
        "aaba",
        "aabb",
        "ababab",
        "aaaa",
        "aabbaa",
        "aaaba",
        "b!b",
        "ab!b",
        "ba!b",
        "bz",
        "éé",
        "😀😀",
      ]) {
        const match = new RegExp(pattern.pattern, "d").exec(input);
        const expected = match?.indices?.flatMap((pair) => pair ?? [-1, -1]) ?? "no match";
        const search = { text: "_" + input + "b", offset: 1, behind: 1 };
        expect(pattern.search("direct", search), pattern.pattern + " " + input).toEqual(expected);
        expect(pattern.search("interpreter", search)).toEqual(expected);
      }
    }
  });
  it("keeps Unicode and case folding on the existing VM", () => {
    const patterns = nativeRegExpSearches(["i", "u"].map((flags) => ({ pattern: "(a)\\1", flags })));
    expect(patterns.map((p) => p.direct)).toEqual([false, false]);
  });
});

describe.each(["standalone", "linear"] as const)("RegExp linkage on %s", (target) => {
  async function build(source: string, regExpLink: "static" | "separate" = "separate", optimize: false | 4 = false) {
    const result = await compile(source, { ir: true, target, regExpLink, sourceMap: false, optimize, emitWat: true });
    expect(result.errors.filter((e) => e.severity === "error").map((e) => e.message)).toEqual([]);
    expect(result.success).toBe(true);
    expect(result.importsHelper.includes("linkRegExpModule")).toBe(!!result.regExpModule);
    return result;
  }

  it("ships no VM for plain code or a closed set of direct literals", async () => {
    for (const source of [
      "export function __regex_run(x:number):number{return x+1}",
      String.raw`export function check(x:number):number{return /:regexp-compiler:/.test(":regexp-compiler:") && /(a+)b\1/.test(x?"aaba":"aab") && /b/.test("ab") ? 1:0}`,
    ]) {
      const result = await build(source);
      expect(result.regExpModule).toBeUndefined();
      if (source.includes("check")) expect(result.wat).not.toContain("$__regex_run");
      const { instance } = await instantiateProject(result);
      const check = instance.exports.check ?? instance.exports.__regex_run;
      expect((check as CallableFunction)(1)).toBe(instance.exports.check ? 1 : 2);
      expect((check as CallableFunction)(0)).toBe(instance.exports.check ? 0 : 1);
    }
  }, 30000);

  it("links the linear safety search without the general interpreter", async () => {
    const result = await build(
      'export function check(x:number):number{return /(a+)+b/.test(x?"aaaaaaaaaaaaaaaaaaaaaaaaaaa":"aab") ? 1:0}',
    );
    expect(result.regExpModule).toBeDefined();
    expect(result.wat).toContain("$__regex_search_linear");
    expect(result.wat).not.toContain("$__regex_run");
    const { instance } = await instantiateProject(result);
    const check = instance.exports.check as (x: number) => number;
    expect([check(1), check(0)]).toEqual([0, 1]);
  }, 30000);

  it("keeps the optimized pair linkable and passes exceptions through the shared tag", async () => {
    const result = await build(
      String.raw`export function check(x:number):number{
      try { return /^(a+)+b\1/i.test(x?"aaaaaaaaaaaaaaaaaaaaaaaaaaa":"aba") ? 1:0; }
      catch(e) { return e instanceof RangeError ? 2:3; }
    }`,
      "separate",
      4,
    );
    expect(result.regExpModule).toBeDefined();
    const { instance } = await instantiateProject(result);
    const check = instance.exports.check as (x: number) => number;
    expect([check(0), check(1)]).toEqual([1, 2]);
  }, 60000);

  it("links mixed static and runtime patterns before startup and isolates instances", async () => {
    const source = String.raw`
      const ready = /a(?=b)/.test("ab");
      const re = /(a)\1/ig;
      export function check(x:number):number {
        const text=x?"aA":"ba";
        if (!ready || !new RegExp(x?"^a":"^b").test(text) || !/a/i.test(text)) return -1;
        // A second, distinct class must use its own offset in the linked table.
        const pair = new RegExp(x ? "[0-9A-C][zà-öa-f]" : "[0-9A-C][a-fzà-ö]");
        if (pair.test(x ? "Bà" : "BB") !== !!x) return -2;
        return re.test(text) ? re.lastIndex : 0;
      }`;
    for (const link of ["static", "separate"] as const) {
      const result = await build(source, link);
      if (link === "static") {
        expect(result.regExpModule).toBeUndefined();
        expect(result.wat).toContain("$__regex_run");
        expect(result.wat).toContain("$__regex_compile_dynamic_full");
      } else {
        expect(result.regExpModule).toBeDefined();
        const vm = new WebAssembly.Module(new Uint8Array(result.regExpModule!));
        expect(new Set(WebAssembly.Module.imports(vm).map((x) => x.module))).toEqual(new Set(["program"]));
      }
      const run = async () => {
        const { instance } = await instantiateProject(result);
        return instance.exports.check as (x: number) => number;
      };
      const a = await run(),
        b = await run();
      expect([a(1), b(1), a(1), a(0), b(1), b(1)]).toEqual([2, 2, 0, 0, 0, 2]);
    }
  }, 60000);
});
