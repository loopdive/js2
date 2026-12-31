// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7148 — the keys of an object made with spread or `Object.assign` have the order they have in Node.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

const PROGRAMS: Record<string, string> = {
  "corpus object/02-spread": `const a = { x: 1, y: 2 };
const b = { ...a, z: 3 };
LOG(Object.keys(b).join(","));
LOG(String(b.x) + " " + String(b.z));`,
  "spread first": `const a = { x: 1, y: 2 };\nLOG(Object.keys({ z: 3, ...a }).join(","));`,
  "copy only": `const a = { x: 1, y: 2 };\nLOG(Object.keys({ ...a }).join(","));`,
  "class instance": `class P { constructor() { this.q = 1; this.p = 2; } }\nLOG(Object.keys({ ...new P(), r: 3 }).join(","));`,
  "integer keys first": `const n = { b: 1, 2: 1, a: 1, 1: 1 };\nLOG(Object.keys({ ...n }).join(","));`,
  nested: `const inner = { m: 1, l: 2 };\nLOG(Object.keys({ ...{ ...inner, k: 3 }, j: 4 }).join(","));`,
  "JSON.stringify": `const a = { x: 1, y: 2 };\nLOG(JSON.stringify({ ...a, z: 3 }));`,
  "Object.entries": `const a = { x: 1, y: 2 };\nconst b = { ...a, z: 3 };\nLOG(Object.entries(b).map((e) => e[0] + "=" + e[1]).join(";"));`,
  "runtime-added keys": `const d = {}; d.d = 1; d.c = 2; d.b = 3; d.a = 4;\nLOG(Object.keys({ ...d }).join(","));`,
  "Object.assign": `const d = {}; d.d = 1; d.c = 2; d.b = 3;\nLOG(Object.keys(Object.assign({}, d, { e: 5 })).join(","));`,
  "symbol key copied": `const s = Symbol("s"); const o = JSON.parse("{}"); o.b = 1; o[s] = 2; o.a = 3;
const c = { ...o };
LOG(Object.keys(c).join(",") + " " + String(c[s]) + " " + String(Object.getOwnPropertySymbols(c).length));`,
};

describe("#7148 the order of the keys of a spread object", () => {
  it("is what it is in Node", async () => {
    const lines = await scriptLines(
      Object.values(PROGRAMS)
        .map((source) => `{ ${source} }`)
        .join("\n"),
    );
    expect(lines).not.toContain("THREW");
  });
});
