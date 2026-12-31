// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7151 — `sort()` without a function orders by text, `undefined` last, as in Node.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

const show = `.map((v) => String(v)).join("|")`;

const PROGRAMS: Record<string, string> = {
  "for…in keys": `const keys = [];\nfor (const k in { b: 1, a: 2 }) keys.push(k);\nLOG(keys.sort().join(","));`,
  "pushed strings": `const s = []; s.push("c"); s.push("a"); s.push("b");\nLOG(s.sort().join());`,
  "pushed numbers": `const n = []; n.push(3); n.push(1); n.push(2);\nLOG(n.sort().join());`,
  "numbers compare as strings": `const n = []; n.push(10); n.push(9); n.push(1); n.push(100);\nLOG(n.sort().join());`,
  "reassigned to a literal": `let keys = [];\nfor (const k in { b: 1, a: 2 }) keys.push(k);\nkeys = ["z", "y"];\nLOG(keys.sort().join(","));`,
  "undefined sorts last": `const m = []; m.push(10); m.push(undefined); m.push("b"); m.push(9); m.push(undefined); m.push("a");\nLOG(m.sort()${show});`,
  "null sorts as 'null'": `const m = []; m.push("o"); m.push(null); m.push("m"); m.push(undefined); m.push("p");\nLOG(m.sort()${show});`,
  "booleans and signs": `const m = []; m.push(true); m.push(false); m.push(-1); m.push(0);\nLOG(m.sort()${show});`,
  "sorts in place": `const m = []; m.push("b"); m.push("a");\nm.sort();\nLOG(m.join());`,
  "empty and single": `const e = []; const o = []; o.push("x");\nLOG(String(e.sort().length) + o.sort().join());`,
  // SortCompare step 5: ToString(Symbol) throws, an element's own toString throwing propagates.
  "Symbol element throws TypeError": `const m = []; m.push("b"); m.push(Symbol("s")); m.push("a");\nlet r = "none"; try { m.sort(); } catch (e) { r = String(e instanceof TypeError); }\nLOG(r);`,
  "throwing toString propagates": `const k = []; k.push({ toString() { throw new RangeError("x"); } }); k.push("a");\nlet q = "none"; try { k.sort(); } catch (e) { q = String(e instanceof RangeError); }\nLOG(q);`,
  "stable for equal ToString": `const st = []; st.push(10); st.push("10"); st.push(1); st.push("1");\nst.sort();\nLOG(String(st[0] === 1) + String(st[1] === "1") + String(st[2] === 10) + String(st[3] === "10"));`,
  // Spec: the undefineds, then the holes (SortIndexedProperties leaves them trailing).
  "hole after undefined": `const g = ["b", , "a", undefined];\ng.sort();\nLOG([0, 1, 2, 3].map((i) => String(i in g)).join(" ") + " " + String(g[0]) + String(g[1]) + String(g[2]));`,
  "inside a function (control)": `function f() { const s = []; s.push("c"); s.push("a"); return s.sort().join(); }\nLOG(f());`,
};

/** So many programs in one script: with all of them, the compiler keeps the process busy for a minute on a busy machine. */
const TOGETHER = 5;

describe("#7151 sort() without a function", () => {
  const names = Object.keys(PROGRAMS);
  const groups = names.flatMap((_, i) => (i % TOGETHER ? [] : [names.slice(i, i + TOGETHER)]));
  it.each(groups.map((group) => [group.join(", "), group] as const))("%s", async (_title, group) => {
    const lines = await scriptLines(group.map((name) => `{ ${PROGRAMS[name]} }`).join("\n"));
    expect(lines).not.toContain("THREW");
  });
});
