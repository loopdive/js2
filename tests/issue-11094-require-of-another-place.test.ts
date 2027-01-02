// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11094) `createRequire` for another place than the file's own makes a `require`; only a use of it ends the program. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { exportsOf } from "./helpers/answers-as-node.js";
import { compileProjectApart } from "./helpers/child-compile.js";

const root = mkdtempSync(join(tmpdir(), "js2-11094-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, "data.json"), '"linked"');

const ELSEWHERE = `
import { createRequire } from "node:module";
import * as module from "node:module";
const failure = (use) => { try { return String(use()); } catch (error) { return error.message.replace(/ \\(.*/, ""); } };
const asked = [];
const place = (address) => { asked.push(address); return address; };
let load;
load = createRequire(place("file:///another/place.js"));
const other = module.createRequire("/a/third.js");
const make = (0, createRequire);
const third = (createRequire)("/b/fourth.js");
const answers = [typeof make("/c/fifth.js"), typeof third, typeof load, typeof load.resolve, load === other, asked.join()];
for (const use of [() => load("x"), () => load.resolve("x"), () => other("x")]) answers.push(failure(use));
`;
const ANSWERS = [
  "function",
  "function",
  "function",
  "function",
  "false",
  "file:///another/place.js",
  "Not supported by js2: createRequire",
  "Not supported by js2: require.resolve",
  "Not supported by js2: createRequire",
];

it.concurrent.each<[string, string, string[]]>([
  ["no require of its own place", "", []],
  ["the require of a bundler", `answers.push(require("./data.json"));`, ["linked"]],
  ["one of its own place too", `answers.push(createRequire(import.meta.url)("./data.json"));`, ["linked"]],
])("a file with %s", { timeout: 300_000 }, async (_, more, linked) => {
  const entry = join(root, `main${more.length}.mjs`);
  writeFileSync(entry, `${ELSEWHERE}${more}\nexport const result = () => answers.join("|");`);
  const compiled = await compileProjectApart(entry, {
    target: "standalone",
    platform: "node",
    allowJs: true,
    ir: true,
    prefer: "quick-build",
  });
  const { result } = await exportsOf(compiled);
  expect((result!() as string).split("|")).toEqual([...ANSWERS, ...linked]);
});
