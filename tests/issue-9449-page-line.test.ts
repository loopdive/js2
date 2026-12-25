// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9449) What crosses between a program and its page, number by number.
import { beforeAll, describe, expect, it } from "vitest";
import { build, run, type Target } from "./helpers/web-page.js";

/** The names are of the page's interfaces, which is all that a program can call; the embedder's functions do their own. */
const PROGRAM = `
  const page = {
    echo: (value) => crypto.getRandomValues(value),
    apply: (call, value) => crypto.digest(call, value),
    fail: (...values) => crypto.decrypt(...values),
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
  export function big() {
    try {
      page.echo([1, 2n]);
    } catch (error) {
      return error.name + ", " + page.echo("after");
    }
  }
`;

const crypto = {
  getRandomValues: (value: unknown) => value,
  digest: (call: (value: unknown) => unknown, value: unknown) => call(value),
  decrypt: (number: number, text: string) => {
    throw new RangeError(`${number} ${text}`);
  },
};

describe.each<Target>(["standalone", "linear"])("#9449 the line between a program and its page, %s", (target) => {
  let api: ReturnType<typeof run>["api"];
  beforeAll(async () => {
    api = run(await build(PROGRAM, target, { allowJs: true, fileName: "program.js" }), { crypto }).api;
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
    expect(api.big!()).toBe("TypeError, after");
  });
});
