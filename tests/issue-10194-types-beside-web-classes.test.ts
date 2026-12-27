// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10194: a program that uses `URL` or another class of the web platform keeps the proven types of its functions. */
import { describe, expect, it } from "vitest";
import { auditSource } from "../scripts/npm-globals/audit-source.mts";
import { leavesBuiltIns } from "../scripts/lib/library-proof.mts";
import { withUses } from "../src/compiler/realm-library-supply.js";
import { joinWebLibrary, WEB_LIBRARY_PARTS } from "../src/compiler/web-library.js";
import { runAll } from "./helpers/number-vector-programs.js";
import { proven } from "./helpers/proven-functions.js";

const SLOW = 180_000;
/** What a program gets that names `globals`. */
const librariesOf = (...globals: string[]) =>
  joinWebLibrary([
    ...new Set(
      WEB_LIBRARY_PARTS.filter(({ library }) => globals.some((name) => library.globals.includes(name))).flatMap(
        withUses,
      ),
    ),
  ]);
const TWICE = "function twice(value) { return value + value; }";
const typesBeside = (globals: readonly string[], program: string) =>
  proven({ "main.js": `${TWICE} ${program} export {};` }, "main.js", librariesOf(...globals));

describe("#10194 the proven types of a program", () => {
  it.each([
    ["URL"],
    ["Headers"],
    ["AbortController"],
    ["FormData"],
    ["btoa", "crypto"],
    ["Request", "Response"],
    ["URL", "Headers", "Event", "ReadableStream"],
  ])("stay beside %s %s %s %s", (...globals) => {
    const named = globals.filter(Boolean);
    expect(typesBeside(named, `${named.join("; ")}; twice(1);`)).toEqual(["twice(value number) number"]);
  });

  it.each([["structuredClone"], ["URL", "structuredClone"]])("are only those of numbers beside %s %s", (...globals) => {
    const named = globals.filter(Boolean);
    expect(typesBeside(named, `${named.join("; ")}; twice("a");`)).toEqual([]);
  });

  it("know that a class of the library may call the program", () => {
    const program = `new URL({ toString() { twice("a"); return "x:y"; } }); twice(1);`;
    expect(typesBeside(["URL"], program)).toEqual([]);
  });
});

describe("#10194 a private name", () => {
  const W = "{ String.prototype.found = 1; }";
  it.each([
    ["a method of a private object", `#d = { f() ${W} }; go() { this.#d.f(); }`],
    ["a private function", `#d = () => ${W}; go() { this.#d(); }`],
    ["a private method", `#d() ${W} go() { this.#d(); }`],
    ["a private method of the class", `static #d() ${W} static go() { this.#d(); }`],
    ["a private getter", `get #d() ${W} go() { return this.#d; }`],
    ["a private setter", `set #d(value) ${W} go() { this.#d = 1; }`],
    ["what another method stores", `#d; set() { this.#d = () => ${W}; } go() { this.#d(); }`],
    ["what one stores in another object", `#d; set(o) { o.#d = () => ${W}; } go(o) { o.#d(); }`],
    ["the elements of a private array", `#d = [() => ${W}]; go() { for (const f of this.#d) f(); }`],
    ["what a method gives away", `#d = { f() ${W} }; go() { return this.#d; }`],
  ])("leads from a method that other code calls to %s", (_, members) => {
    const found = auditSource(`class A { ${members} } globalThis.A = A; other(); export {};`);
    expect(found).toContainEqual(expect.objectContaining({ kind: "change", key: "found" }));
  });

  it("is found in an object whose parent the file does not show", () => {
    const found = auditSource(
      `class A extends B { #d = () => ${W}; static go(o) { o.#d(); } } globalThis.A = A; other(); export {};`,
    );
    expect(found).toContainEqual(expect.objectContaining({ kind: "change", key: "found" }));
  });
});

/** `code(object)` reads a private name of an object that the analysis may not know. */
const FAILURE = `${TWICE}
  class Failure extends Error { #code = 1; constructor(code) { super(); if (code) this.#code = code; }
    static code(object) { return object.#code; } static set(object, code) { object.#code = code; } }`;

describe("#10194 an object that comes back from other code", () => {
  it.each([
    ["was thrown", `Promise.try(() => { throw new Failure("s"); }).catch((e) => twice(Failure.code(e)));`],
    [
      "is of the language",
      `class Given { constructor(object) { return object; } }
       class Marked extends Given { #mark = "s"; static of(object) { return object.#mark; } }
       new Marked(Array.prototype); twice(Marked.of(Array[["proto", "type"].join("")]));`,
    ],
    [
      "gets another value",
      `const own = new Failure(); Promise.try(() => { throw own; }).catch((e) => { Failure.set(e, "s"); twice(Failure.code(own)); });`,
    ],
  ])("has its private names where it %s", (_, code) => {
    expect(typesBeside([], `${FAILURE.slice(TWICE.length)} twice(1); ${code}`)).toEqual([]);
  });
});

describe("#10194 a key that is not spelled", () => {
  it("means no private field", () => {
    const gives = (field: string) =>
      leavesBuiltIns({
        library: { name: "test", globals: ["f"], members: [] },
        text: `class A { ${field} = { run() { String.prototype.x = 1; } }; } globalThis.f = new A(); export {};`,
      });
    expect([gives("#own"), gives("own"), gives('"#own"')]).toEqual([true, false, false]);
  });

  it.each([
    ["a store", `const object = { "#a": 1 }; object[globalThis.key] = "s"; twice(object["#a"]);`],
    ["a loop", `const object = { "#a": 1 }; for (const key in object) object[key] = "s"; twice(object["#a"]);`],
    ["a copy", `const object = { ...{ "#a": "s" } }; twice(1); twice(object["#a"]);`],
    ["a pattern", `const { "#a": a } = { "#a": "s" }; twice(1); twice(a);`],
    [
      "a definition",
      `const object = {}; Object.defineProperty(object, "#a", { value: "s" }); twice(1); twice(object["#a"]);`,
    ],
    ["a field", `class A { "#a" = "s"; #a = 1; read() { return this["#a"]; } } twice(1); twice(new A().read());`],
  ])("means a property that only looks like one, for %s", (_, program) => {
    expect(typesBeside([], program)).toEqual([]);
  });
});

it.each(["standalone", "linear"] as const)(
  "#10194 a program reads a private name of what it catches on %s",
  async (target) => {
    const program = `${FAILURE} let seen = 0; twice(1);
      await Promise.try(() => { throw new Failure("s"); }).catch((e) => { seen = twice(Failure.code(e)).length; });
      export function run() { return seen; }`;
    expect((await runAll(program, ["run"], target)).values).toEqual([2]);
  },
  SLOW,
);

describe.each(["standalone", "linear"] as const)("#10194 programs with a class of the web platform on %s", (target) => {
  it(
    "answer as Node does",
    async () => {
      const program = `${TWICE}
        const url = new URL("../c?x=1#y", "https://user@example.org:8080/a/b/");
        url.searchParams.append("z", twice("q"));
        const headers = new Headers({ [twice("A")]: twice("b") });
        const seen = [];
        const { signal } = new AbortController();
        headers.forEach((value, name) => seen.push(name + value));
        const all = [url.href, btoa(twice("ab")), seen.join(), signal.aborted, twice(4)].join(" ");
        export function run() { return all === "https://user@example.org:8080/a/c?x=1&z=qq#y YWJhYg== aabb false 8" ? 1 : 0; }`;
      const { values } = await runAll(program, ["run"], target);
      expect(values).toEqual([1]);
    },
    SLOW,
  );
});
