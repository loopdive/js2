// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11028 — The code of a CommonJS file is sloppy unless it says "use strict", also where js2 makes a module of the file.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withFilesCut } from "../src/ir-option/large-files.js";
import { moduleGraph } from "../src/ir-option/module-graph.js";
import { resolveProject } from "../src/project-resolution.js";
import { parseModule } from "../src/resolve/module-specifiers.js";
import { isStrictModule } from "../src/shared/is-strict-function.js";
import { projectExports } from "./helpers/on-disk.js";

/** Function bodies that answer differently in sloppy and in strict code. */
const ANSWERS = `
function self() { return this; }
function mapped(a) { arguments[0] = 9; return a; }
function strict(a) { "use strict"; arguments[0] = 9; return [a, this === undefined]; }
function nameOf(run) { try { return run(); } catch (error) { return error.name; } }
function answers() {
  return JSON.stringify({
    self: self() === undefined,
    mapped: mapped(1),
    strict: strict(1),
    undeclared: nameOf(function () { undeclared = 5; return undeclared; }),
    frozen: nameOf(function () { var frozen = Object.freeze({ x: 1 }); frozen.x = 2; return frozen.x; }),
  });
}
`;

const IN_A_BLOCK = `
function answers() {
  function inner(c) { if (c) { function g() { return "g"; } } return typeof g; }
  return inner(true) + " " + inner(false);
}
`;

const SLOPPY = '{"self":false,"mapped":9,"strict":[1,true],"undeclared":5,"frozen":1}';
const STRICT = '{"self":true,"mapped":1,"strict":[1,true],"undeclared":"ReferenceError","frozen":"TypeError"}';

const importing = (text: string) => ({
  "main.mjs": `import answers from "./answers.cjs";\nexport { answers };`,
  "answers.cjs": `${text}module.exports = answers;`,
});

const EXPORTED = `${ANSWERS}module.exports = { answers };`;

const PROGRAMS: [string, Record<string, string>, string][] = [
  ["an imported file", importing(ANSWERS), SLOPPY],
  ['an imported file with "use strict"', importing(`/* first */ "use strict";${ANSWERS}`), STRICT],
  ["a function in a block of an imported file", importing(IN_A_BLOCK), "function undefined"],
  ["an entry file", { "main.cjs": EXPORTED }, SLOPPY],
  [
    "an entry file with a function in a block at its top",
    { "main.cjs": `{ function inner() {} inner(); }${EXPORTED}` },
    SLOPPY,
  ],
  ['an entry file with "use strict"', { "main.cjs": `"use strict";${EXPORTED}` }, STRICT],
  [
    "an entry file that requires",
    { "main.cjs": `var other = require("./other.js");${EXPORTED}`, "other.js": "module.exports = 1;" },
    SLOPPY,
  ],
  [
    "an ES module that imports such a file",
    { "main.mjs": `import "./other.cjs";${ANSWERS}export { answers };`, "other.cjs": "module.exports = 1;" },
    STRICT,
  ],
];

const inNode = (code: string): string =>
  execFileSync(process.execPath, ["-p", `${code}; answers()`], { encoding: "utf8" }).trim();

it("the expected answers are those of Node", () => {
  expect(inNode(ANSWERS)).toBe(SLOPPY);
  expect(inNode(`"use strict";${ANSWERS}`)).toBe(STRICT);
  expect(inNode(IN_A_BLOCK)).toBe("function undefined");
});

it.each(PROGRAMS)("%s", { timeout: 120_000 }, async (_name, files, expected) => {
  expect((await projectExports(files, { target: "standalone" })).answers()).toBe(expected);
});

it.each(["\n", "\r\n"])("keeps a #! line first, ended by %j", (newline) => {
  const root = mkdtempSync(join(tmpdir(), "js2-11028-"));
  try {
    writeFileSync(join(root, "main.cjs"), `#!/usr/bin/env node${newline}first = 1;`);
    const { program } = resolveProject(join(root, "main.cjs"), { target: "wasi" });
    expect(program.files[program.entry]).toBe(`#!/usr/bin/env node${newline}"__cjs_sloppy";first = 1;`);
  } finally {
    rmSync(root, { recursive: true });
  }
});

it.each([
  ['"__cjs_sloppy";', false],
  ["", true],
])("each piece of a large module that begins with %j has its strictness", (start, isStrict) => {
  const filler = `"${"x".repeat(2_000)}";`;
  const program = {
    files: { "main.js": `${start}${filler} let a = 1;\n${filler} a = 2;\n${filler} export const b = a;` },
    entry: "main.js",
  };
  const cut = withFilesCut(program, [moduleGraph(program).entry], 2_000).program;
  const pieces = Object.entries(cut.files).filter(([, text]) => text.includes(filler));
  expect(pieces.map(([name, text]) => isStrictModule(parseModule(name, text)))).toEqual([isStrict, isStrict, isStrict]);
});
