// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9104) A lexical declaration of a case block hides the outer binding of its name, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const run = (declarations: string, body: string): string =>
  `${declarations}\nconst f = (x) => { ${body} };\nconst seen = [0, 1, 2].map((x) => { try { return f(x); } catch (error) { return error.name; } });\nconsole.log(JSON.stringify(seen));`;

const PROGRAMS: Record<string, string> = {
  "a let over a captured const": run("const r = 5;", `switch (x) { case 0: let r = 7; return r; default: return x; }`),
  "a let over a local, read after the switch": run(
    "",
    `let r = 5; switch (x) { case 0: let r = 7; x = r; break; case 1: r = 8; x = r; } return [x, r];`,
  ),
  "a parameter and a closure over each": run(
    "",
    `const outer = () => x; let inner = outer; switch (x) { case 1: const x = 9; inner = () => x; } return [outer(), inner()];`,
  ),
  "the discriminant and the case tests": run(
    "",
    `let r = x; switch (r) { case (() => r)(): let r = 1; return "same"; } return "none";`,
  ),
  "a pattern and a class": run(
    "",
    `const n = 1, C = 2; switch (x) { case 1: const { n } = { n: x + 3 }; class C { static v = n; } return [n, C.v]; } return [n, C];`,
  ),
  "nested switches and a loop": run(
    "",
    `let r = 0; for (const i of [0, 1]) switch (i) { case 0: let r = x; switch (r) { case 1: let r = "in"; x = r; } } return [x, r];`,
  ),
  "a binding of the module": `let r = 1; const read = () => r;\nswitch (read()) { case 1: let r = 2; r++; console.log(r, read()); }\nr = 5; console.log(r, read());`,
  "a clause that skips the declaration, under string tests": run(
    "",
    `let r = x; switch (String(x)) { case "0": let r = "b"; return r; case "1": r = "c"; } return r;`,
  ),
};

it.each(Object.entries(PROGRAMS))("#9104 %s", async (_what, text) => {
  await modulesPrintAsNode({ "entry.mjs": text });
});
