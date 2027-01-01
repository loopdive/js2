// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { CHECKOUT } from "../scripts/node/tests/fetch.mjs";
import { GUEST_ESM, IMPORT_TRACE } from "../src/node/library/generated/commonjs.js";
import { own } from "../src/node/library/library-text.js";
import { resolveProject } from "../src/project-resolution.js";
import { runCommand } from "../src/threads.js";
import { compileProjectApart } from "./helpers/child-compile.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

const childSource = `export const url = import.meta.url;
export const path = (bare = false) => import(bare ? "path" : "node:path");
export const fail = () => import("./missing.mjs");`;

function project(main: string, caller: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-guest-trace-")));
  roots.push(root);
  const entry = join(root, "main.cjs");
  mkdirSync(join(root, "templates"));
  writeFileSync(entry, main);
  writeFileSync(join(root, "templates/caller.cjs"), caller);
  writeFileSync(join(root, "templates/child.mjs"), childSource);
  const options = {
    target: "standalone",
    platform: "node",
    environment: "wasi",
    resolve: { projectRoot: root, guestCommonJs: ["templates/caller.cjs", "templates/child.mjs"] },
  } as const;
  return { root, entry, options };
}

it("ships the guest runtime and links both spellings once without enabling diagnostics", () => {
  const library = new NodeLibrary(CHECKOUT);
  expect(GUEST_ESM).toBe(own(library, "guest-esm"));
  expect(IMPORT_TRACE).toBe(own(library, "import-trace"));
  const { entry, options } = project("require(process.argv[2]);", 'module.exports = () => import("./child.mjs");');
  const { program, failures } = resolveProject(entry, options);
  expect(failures).toEqual([]);
  const text = Object.values(program!.files).join("\n");
  expect(text.match(/as guestBuiltin\d+ } from "(?:node:)?path"/g)).toHaveLength(1);
  expect(text).not.toContain("node:diagnostics_channel");
  expect(text).not.toContain(IMPORT_TRACE);
});

it("traces cross-file loads with each copied parent and shares jobs with the entry", { timeout: 600_000 }, async () => {
  const { root, entry, options } = project(
    `
const fs = require("node:fs");
const dir = process.argv[2];
fs.mkdirSync(dir);
for (const name of ["caller.cjs", "child.mjs"]) fs.copyFileSync("templates/" + name, dir + "/" + name);
const caller = require("./" + dir + "/caller.cjs");
caller(() => import("path")).then(
  code => { process.exitCode = code; },
  error => { console.error(error.message); process.exitCode = 4; },
);
`,
    `
const trace = require("node:diagnostics_channel").tracingChannel("module.import");
const { pathToFileURL } = require("node:url");
const events = [];
const record = name => ctx => events.push([name, ctx]);
const handlers = { start: record("start"), end: record("end"), error: record("error"),
  asyncStart: record("asyncStart"), asyncEnd: record("asyncEnd") };
module.exports = async function run(fromMain) {
  const parent = pathToFileURL(__filename).href;
  trace.subscribe(handlers);
  const marker = Error("getter");
  let bad;
  try { await import("./child.mjs", { get with() { throw marker; } }); } catch (e) { bad = e; }
  if (bad !== marker || events.length) throw Error("validation");
  const a = await import("./child.mjs");
  const b = await import("./child.mjs");
  const path = await b.path();
  let err;
  try { await b.fail(); } catch (e) { err = e; }
  trace.unsubscribe(handlers);
  const last = await a.path();
  if (a !== b || last !== path || path.sep !== "/" || !err || err.code !== "ERR_MODULE_NOT_FOUND") throw Error("load");
  const success = "start,end,asyncStart,asyncEnd";
  const order = events.map(e => e[0]).join(",");
  if (order !== [success, success, success, "start,end,error,asyncStart,asyncEnd"].join(",")) throw Error("order " + order);
  const [x,y,z,w] = [events[0][1], events[4][1], events[8][1], events[12][1]];
  if (x === y || x.url !== "./child.mjs" || y.url !== x.url || z.url !== "node:path" ||
      w.url !== "./missing.mjs" || x.result !== a || y.result !== b || z.result !== path || w.error !== err)
    throw Error("context");
  for (let i=0; i<events.length; i++) {
    const ctx = events[i][1];
    if (Object.getPrototypeOf(ctx) !== null || ctx.parentURL !== (i < 8 ? parent : a.url) ||
        ctx !== (i<4 ? x : i<8 ? y : i<12 ? z : w)) throw Error("identity");
  }
  const fromCopy = await a.path(true);
  events.length = 0;
  trace.subscribe(handlers);
  const fromEntry = await fromMain();
  trace.unsubscribe(handlers);
  if (fromEntry !== path || fromCopy !== path) throw Error("split builtin");
  if (events.map(e => e[0]).join(",") !== success || events[0][1].url !== "path" ||
      events[0][1].parentURL !== pathToFileURL(process.argv[1]).href || events[0][1].result !== path)
    throw Error("entry");
  return 23;
};
`,
  );
  const native = spawnSync(process.execPath, [entry, "native"], { cwd: root, encoding: "utf8" });
  expect(native.status, native.stderr).toBe(23);
  const result = await compileProjectApart(entry, {
    ...options,
    besideLinear: true,
    prefer: "quick-build",
    skipSemanticDiagnostics: true,
    emitWat: false,
  });
  for (const [index, image] of [result, result.linear!].entries()) {
    expect(image.success, JSON.stringify(image.errors)).toBe(true);
    expect(runCommand(image.binary, { args: ["/main.cjs", "guest" + index], preopens: { "/": root } })).toBe(
      native.status,
    );
  }
});
