// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { resolveProject } from "../src/project-resolution.js";
import { runCommand } from "../src/threads.js";
import { nodeCommandsApart } from "./helpers/child-compile.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-loaders-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const write = (file: string, text: string) => {
  const name = join(root, file);
  writeFileSync(name, text);
  return name;
};

async function compare(entry: string, expected: number) {
  const native = spawnSync(process.execPath, [join(root, entry)], { encoding: "utf8" });
  expect(native.status, native.stderr).toBe(expected);
  const variants = await nodeCommandsApart(root, entry, []);
  expect(variants.map(({ target }) => target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of variants) expect(runCommand(binary, command)).toBe(native.status);
}

mkdirSync(join(root, "lib"));
write("lib/package.json", JSON.stringify({ imports: { "#choice": { import: "./es.cjs", require: "./sync.cjs" } } }));
write("lib/es.cjs", 'module.exports = { mode: "import" };');
write("lib/sync.cjs", 'module.exports = { mode: "require" };');
write("lib/other.cjs", 'module.exports = { mode: "other" };');
write("lib/no.cjs", 'throw Error("unreachable");');
write(
  "lib/handlers.cjs",
  `
module.exports = {
  async viaImport(id) { return (await import(id)).default; },
  viaThen: x => Promise.resolve(x).then(x => require(x)),
  viaRequire(id) { return require(id); }
};
`,
);
write(
  "lib/create.mjs",
  `
import {createRequire} from "node:module";
const load = createRequire(import.meta.url);
export function viaCreate(name) { return load(name); }
`,
);
write("facade.mjs", 'export {viaCreate as created} from "./lib/create.mjs";');

it("uses the callee's package conditions, base and cache across callbacks", { timeout: 420000 }, async () => {
  write(
    "entry.mjs",
    `
    import handlers from "./lib/handlers.cjs";
    import {created} from "./facade.mjs";
    const {viaThen, viaImport, viaRequire} = handlers;
    const checks = [];
    let calls = 0;
    [viaThen, viaImport, viaRequire, created].forEach(load => {
      const mode = load === viaImport ? "import" : "require";
      const names = new Map([["#choice",mode],["./other.cjs","other"]]);
      for (const [id, expected] of names) {
        const first = load((calls++,id));
        checks.push(Promise.resolve(first).then(async item => {
          if (item.mode !== expected || item !== await load(id)) throw Error("wrong load");
        }));
      }
      for (const id of new Set(["./other.cjs"])) {
        checks.push(Promise.resolve(load(id)).then(async item => {
          if (item !== await created("./other.cjs")) throw Error("wrong cache");
        }));
      }
    });
    await Promise.all(checks);
    if (calls === 8 && checks.length === 12) process.exitCode = 23;
  `,
  );
  await compare("entry.mjs", 23);
});

const graph = (source: string) => {
  const entry = write("consumer.mjs", 'import {created} from "./facade.mjs";\n' + source);
  return resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  }).fileKeys;
};
it("keeps unrelated callback arguments out of the selected graph", () => {
  const files = graph(`
    [created].forEach(load => {
      function shadow(load) { load("./no.cjs"); }
      for (const id of ["./sync.cjs"]) load(id);
    });
  `);
  expect(files.has(join(root, "lib/sync.cjs"))).toBe(true);
  expect(files.has(join(root, "lib/no.cjs"))).toBe(false);
});

it.each([
  '[created].forEach(load => { load = other; load("./no.cjs"); });',
  '[created, ...others].forEach(load => load("./no.cjs"));',
  'function f(Set) { for (const id of new Set(["./no.cjs"])) created(id); }',
  'for (const id of ["./no.cjs", null]) created(id);',
  'for (const id of ["./no.cjs", null]) { created(id); if (id === null) continue; }',
  'for (let id of ["./no.cjs"]) created(id);',
  'for (const id of ["./no.cjs", ...others]) created(id);',
  'for (const id of ["./no.cjs", userInput]) created(id);',
  'function f(Promise) { Promise.resolve("./no.cjs").then(id => created(id)); }',
])("does not infer requests from %s", (source) => {
  expect(graph(source).has(join(root, "lib/no.cjs"))).toBe(false);
});

it("follows conditional tuple keys and updates only on the same collection", () => {
  const files = graph(`
    const names = new Map([ok ? ["./es.cjs", 1] : [null]]);
    if (ok) names.set("./sync.cjs", 2);
    { const names = new Map(); names.set("./no.cjs", 3); }
    for (const [id] of names) {
      if (id === null) continue;
      created(id);
    }
    const others = new Set();
    others.add("./other.cjs");
    for (const id of others) created(id);
  `);
  for (const file of ["es", "sync", "other"]) expect(files.has(join(root, "lib", file + ".cjs"))).toBe(true);
  expect(files.has(join(root, "lib/no.cjs"))).toBe(false);
});

it("refuses to infer an oversized table even when its strings repeat", () => {
  const requests = JSON.stringify(Array(65).fill("./no.cjs"));
  expect(graph(`for (const id of ${requests}) created(id);`).has(join(root, "lib/no.cjs"))).toBe(false);
});

it("publishes independent search paths for cached modules under node_modules", { timeout: 180000 }, async () => {
  const dir = join(root, "lib/node_modules/demo");
  mkdirSync(dir, { recursive: true });
  write("lib/node_modules/demo/index.js", "module.exports = module.paths;");
  write(
    "paths.cjs",
    `
    const id = "./lib/node_modules/demo";
    const file = require.resolve(id);
    const paths = require(id);
    const before = paths.map(p => p.slice(__dirname === "/" ? 0 : __dirname.length)).slice(0,3);
    if (before.join("|") !== "/lib/node_modules/demo/node_modules|/lib/node_modules|/node_modules") throw Error("wrong directories");
    if (require.cache[file].paths !== paths) throw Error("wrong record");
    paths.pop();
    delete require.cache[file];
    const other = require(id);
    if (other !== paths && other.length === paths.length + 1) process.exitCode = 31;
  `,
  );
  await compare("paths.cjs", 31);
});
