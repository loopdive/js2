// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6613: an array literal whose elements have different types.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

/** What `expression` answers as text; `!` and the message for a throw. */
async function answerOf(expression: string): Promise<string> {
  const source = `export function answer() { try { return "" + (${expression}); } catch (e) { return "!" + e.message; } }`;
  return (await js2Exports(source, { allowJs: true, skipSemanticDiagnostics: true })).answer!() as string;
}

const OBJ = `const obj = { year: -271821, month: 4, day: 18 };`;

describe("#6613 heterogeneous array literal, standalone — single module", () => {
  it("constructs a literal whose siblings are not structs at all (base tree: every one traps)", async () => {
    expect(await answerOf(`(() => { ${OBJ} return [obj, "str"].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { ${OBJ} return [obj, 1].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { ${OBJ} return [obj, true].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { ${OBJ} return [obj, [1, 2]].length; })()`)).toBe("2");
  });

  it("reads every element back with its own type — the widening is not a trap traded for a wrong value", async () => {
    expect(
      await answerOf(`(() => { ${OBJ} let s = ""; for (const v of [obj, "str"]) s += typeof v; return s; })()`),
    ).toBe("objectstring");
    expect(await answerOf(`(() => { ${OBJ} return [obj, "str"].map((v) => typeof v).join("|"); })()`)).toBe(
      "object|string",
    );
  });

  it("leaves every literal that already worked exactly as it was", async () => {
    expect(await answerOf(`(() => { ${OBJ} return ["str", obj].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { ${OBJ} return [obj, undefined].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { ${OBJ} return [obj, null].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { return [{ a: 1 }, "s"].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { ${OBJ} return [obj, obj].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { return ["a", "b"].length; })()`)).toBe("2");
    expect(await answerOf(`(() => { return [1, 2].length; })()`)).toBe("2");
    expect(
      await answerOf(
        `(() => { class Shape { constructor() { this.n = 1; } } class Circle extends Shape { constructor() { super(); this.n = 2; } }
          const a = [new Circle(), new Shape()]; return a[0].n + "," + a[1].n; })()`,
      ),
    ).toBe("2,1");
  });
});

const PROVIDER = `
  export const NS = Object.freeze({
    __proto__: null,
    mk: (y) => ({ y: y }),
    tag: "prov",
  });`;

const CONSUMER = `
  const local = { year: 1, month: 2, day: 3 };
  export function mixedLocal() { return [local, "str"].length; }
  export function mixedLocalTypes() {
    let n = 0;
    for (const v of [local, "str"]) n += typeof v === "string" ? 10 : 1;
    return n;
  }
  export function mixedForeign() { return [NS.mk(1), "str"].length; }
  export function foreignTypes() {
    let n = 0;
    for (const v of [NS.mk(1), "str"]) n += typeof v === "string" ? 10 : 1;
    return n;
  }`;

describe("#6613 heterogeneous array literal, standalone — linked pair", () => {
  it("widens a consumer-local mixed literal in a LINKED build, and leaves the foreign-element control alone", async () => {
    const exports = await exportsOfTwoFiles(PROVIDER, "NS", CONSUMER);
    expect(exports.mixedForeign!()).toBe(2);
    expect(exports.foreignTypes!()).toBe(11);
    expect(exports.mixedLocal!()).toBe(2);
    expect(exports.mixedLocalTypes!()).toBe(11);
  });
});
