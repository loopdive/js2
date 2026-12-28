// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9449) What crosses between a program and its page, number by number.
import { JSDOM } from "jsdom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildCompiledImports } from "../src/runtime.js";
import { build, run, type Target } from "./helpers/web-page.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

/** The names are of one of the page's interfaces that js2 has no library for; the embedder's functions do their own. */
const PROGRAM = `
  const page = {
    echo: (value) => indexedDB.open(value),
    apply: (call, value) => indexedDB.cmp(call, value),
    fail: (...values) => indexedDB.databases(...values),
  };
  export function echo(kind) {
    const values = {
      numbers: [0, -0, -1, 1.5, 1e300, 2 ** 53, NaN, Infinity, -Infinity],
      others: [undefined, null, true, false, [], [[1], [[]]], { a: { b: [NaN] }, "": 0 }],
      texts: ["", "a", "a", "\\0", "\\ud83d", "\\ud83d\\ude00", "x".repeat(41), "x".repeat(41), "y".repeat(3000)],
    };
    return same(page.echo(values[kind]), values[kind]) ? 1 : 0;
  }
  function same(left, right) {
    if (typeof left !== "object" || left === null) return Object.is(left, right);
    const keys = Object.keys(right);
    return Object.keys(left).length === keys.length && keys.every((key) => same(left[key], right[key]));
  }
  export function manyTexts(count) {
    let wrong = 0;
    for (let round = 0; round < 2; round++)
      for (let index = 0; index < count; index++) if (page.echo("text " + index) !== "text " + index) wrong++;
    return wrong;
  }
  export function nested(depth) {
    return page.apply((left) => (left === 0 ? "end" : left + nested(left - 1)), depth);
  }
  export function failure() {
    try {
      page.fail(NaN, "why");
    } catch (error) {
      return error.name + ": " + error.message + ", " + page.echo("after");
    }
  }
  export function interrupted() {
    try {
      page.echo([1, { get value() { throw new RangeError(page.echo("inside")); } }]);
    } catch (error) {
      return error.name + ": " + error.message + ", " + page.echo("after");
    }
  }
  export function bytes() {
    const sent = new Uint8Array([7, 0, 255]);
    const back = page.echo(sent);
    return [back.join(), new Uint8Array(page.echo(sent.buffer)).join(), page.echo(sent.buffer).byteLength].join(" ");
  }
  export function givenAway() {
    const bytes = new Uint8Array(3);
    indexedDB.deleteDatabase(bytes);
    return bytes.length + ", " + page.echo("after");
  }
  export function unreadable() {
    try {
      page.echo([1, { get x() { throw new TypeError("no x"); } }]);
    } catch (error) {
      return error.name + ", " + page.echo("after");
    }
  }
`;

/** This one has no use for bytes, so its library cannot make any. */
const PLAIN_PROGRAM = `
  const paragraph = document.querySelector("p");
  let seen = "";
  paragraph.addEventListener("ping", (event) => {
    try { seen = typeof event.detail; } catch (error) { seen = error.name; }
  });
  export const kind = () => seen;
  export function texts(name) {
    paragraph.setAttribute("a" + name, "one" + name);
    return paragraph.getAttribute("a" + name) + paragraph.id;
  }
  export function deep(depth, name) {
    return depth === 0 ? texts(name) : deep(depth - 1, name) + ".";
  }
`;

const indexedDB = {
  open: (value: unknown) => value,
  cmp: (call: (value: unknown) => unknown, value: unknown) => call(value),
  deleteDatabase: (bytes: Uint8Array) => void structuredClone(bytes, { transfer: [bytes.buffer] }),
  databases: (number: number, text: string) => {
    throw new RangeError(`${number} ${text}`);
  },
};

describe.each<Target>(["standalone", "linear"])("#9449 the line between a program and its page, %s", (target) => {
  let api: ReturnType<typeof run>["api"];
  beforeAll(async () => {
    api = run(await build(PROGRAM, target, { allowJs: true, fileName: "program.js" }), { indexedDB }).api;
  }, 120_000);

  it.each(["numbers", "others", "texts"])("carries %s there and back", (kind) => {
    expect(api.echo!(kind)).toBe(1);
  });

  it("knows more texts than it keeps", () => {
    expect(api.manyTexts!(4200)).toBe(0);
  });

  it("carries bytes", () => {
    expect(api.bytes!()).toBe("7,0,255 7,0,255 3");
  });

  it("answers a page that calls the program within a request", () => {
    expect(api.nested!(3)).toBe("321end");
  });

  it("goes on after an error of the page", () => {
    expect(api.failure!()).toBe("RangeError: NaN why, after");
  });

  it("sends nothing of a request whose values cannot be read", () => {
    expect(api.interrupted!()).toBe("RangeError: inside, after");
    expect(api.unreadable!()).toBe("TypeError, after");
  });

  it("leaves the program no bytes when the page gave them away", () => {
    expect(api.givenAway!()).toBe("0, after");
  });

  describe("without bytes", () => {
    let page: ReturnType<typeof run>;
    beforeAll(async () => {
      const result = await build(PLAIN_PROGRAM, target, { allowJs: true, fileName: "program.js" });
      const dom = new JSDOM("<p id=x></p>");
      page = run(result, {}, dom);
    }, 120_000);

    it("reads past bytes that it cannot take", () => {
      const detail = { data: new Uint8Array([7, 1, 2]), name: "new" };
      const { window } = page;
      window.document.querySelector("p")!.dispatchEvent(new window.CustomEvent("ping", { detail }));
      expect(page.api.kind!()).toBe("TypeError");
      expect([page.api.texts!("n"), page.api.texts!("n")]).toEqual(["onenx", "onenx"]);
    });

    it("still agrees with its page after requests that ran out of stack", () => {
      const tooDeep = 50_000;
      const runsOut = (depth: number): boolean => {
        let failed = false;
        try {
          page.api.deep!(depth, depth);
        } catch {
          failed = true;
        }
        expect(page.api.texts!(depth)).toBe(`one${depth}x`);
        return failed;
      };
      expect(runsOut(tooDeep)).toBe(true);
      let [works, fails] = [1, tooDeep];
      while (fails - works > 1) {
        const depth = (works + fails) >> 1;
        if (runsOut(depth)) fails = depth;
        else works = depth;
      }
      // Near the limit the stack ends at another place of the request with each depth.
      for (let depth = works - 20; depth < works + 40; depth++) runsOut(depth);
    });
  });

  it("belongs to one instance", async () => {
    const result = await build(PLAIN_PROGRAM, target, { allowJs: true, fileName: "program.js" });
    const { document } = new JSDOM("<p></p>").window;
    const imports = buildCompiledImports(result, {}, { pageAccess: "trusted", domRoot: document });
    const module = new WebAssembly.Module(result.binary as BufferSource);
    const start = () => {
      const instance = new WebAssembly.Instance(module, imports as unknown as WebAssembly.Imports);
      (instance.exports.__module_init as (() => void) | undefined)?.();
    };
    start();
    expect(start).toThrow("Build imports for each instance");
  }, 60_000);
});
