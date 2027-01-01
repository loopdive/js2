// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { COMMONJS_LOAD, REQUIRE_TRACE } from "../src/node/library/generated/commonjs.js";
import { own } from "../src/node/library/library-text.js";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { CHECKOUT } from "../scripts/node/tests/fetch.mjs";
import { runCommand } from "../src/threads.js";
import { compileApart, compileProjectApart } from "./helpers/child-compile.js";

it("ships the prepared loader and leaves diagnostics unloaded for a plain require", () => {
  expect(COMMONJS_LOAD).toBe(own(new NodeLibrary(CHECKOUT), "commonjs-load"));
  expect(REQUIRE_TRACE).toBe(own(new NodeLibrary(CHECKOUT), "require-trace"));
  const loader = runInNewContext(COMMONJS_LOAD);
  const builtins: string[] = [];
  const program = { cache: Object.create(null), requireBuiltin: (id: string) => builtins.push(id) };
  const require = loader.makeRequire(program, {}, { resolved: { path: { builtin: "path" } } });
  require("path");
  expect(builtins).toEqual(["path"]);
});

const check = `
const trace = require("node:diagnostics_channel").tracingChannel("module.require");
const events = [];
const record = name => context => events.push([name, context]);
const handlers = { start: record("start"), end: record("end"), error: record("error"),
  asyncStart: record("asyncStart"), asyncEnd: record("asyncEnd") };
trace.subscribe(handlers);
const filename = require.resolve("./child.cjs");
const child = require("./child.cjs");
if (require("./child.cjs") !== child || require.cache[filename].exports !== child) throw Error("cache");
let error;
try { require("./absent.cjs"); } catch (e) { error = e; }
trace.unsubscribe(handlers);
require("node:path");
const order = events.map(e => e[0]).join(",");
if (order !== "start,start,end,end,start,end,start,error,end") throw Error(order);
const contexts = events.map(e => e[1]);
for (const [a,b] of [[0,3],[1,2],[4,5],[6,7],[6,8]])
  if (contexts[a] !== contexts[b]) throw Error("changed context");
const [first, nested,,, cached,, failed] = contexts;
if (first === cached || Object.getPrototypeOf(first) !== null || first.result !== child ||
    cached.result !== child || first.parentFilename !== module.filename) throw Error("result");
if (nested.id !== "node:path" || nested.parentFilename !== filename ||
    nested.result !== child.path) throw Error("nested load");
if (!error || error.code !== "MODULE_NOT_FOUND" || failed.error !== error) throw Error("failure");
module.exports = 23;
`;

async function compare(file: string, source: string, guestCommonJs?: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-require-trace-")));
  try {
    mkdirSync(join(root, "templates"));
    const entry = join(root, file);
    writeFileSync(join(root, "templates/check.cjs"), check);
    writeFileSync(join(root, "templates/child.cjs"), 'exports.path = require("node:path");');
    writeFileSync(entry, source);
    const native = spawnSync(process.execPath, [file, "native"], { cwd: root, encoding: "utf8" });
    expect(native.status, native.stderr).toBe(23);
    const options = {
      target: "standalone",
      environment: "wasi",
      platform: "node",
      besideLinear: true,
      prefer: "quick-build",
      skipSemanticDiagnostics: true,
      emitWat: false,
    } as const;
    const result =
      file === "single.cjs"
        ? await compileApart(source, { ...options, fileName: file })
        : await compileProjectApart(entry, { ...options, resolve: { projectRoot: root, guestCommonJs } });
    for (const [index, image] of [result, result.linear!].entries()) {
      expect(image.success, JSON.stringify(image.errors)).toBe(true);
      expect(runCommand(image.binary, { args: ["/" + file, "guest" + index], preopens: { "/": root } })).toBe(
        native.status,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it(
  "traces nested linked loads, repeated hits and failures like native Node",
  () => compare("main.cjs", 'process.exitCode = require("./templates/check.cjs");'),
  600_000,
);

it(
  "traces a guest load once across the static boundary and traces nested guest calls",
  () =>
    compare(
      "main.cjs",
      `
const proc = require("node:process");
const fs = require("node:fs");
const dir = proc.argv[2];
fs.mkdirSync(dir);
for (const name of ["check.cjs", "child.cjs"]) fs.copyFileSync("templates/" + name, dir + "/" + name);
const trace = require("node:diagnostics_channel").tracingChannel("module.require");
let count = 0;
const handlers = { start(ctx) { if (ctx.id === "./" + dir + "/check.cjs") count++; } };
trace.subscribe(handlers);
const result = require("./" + dir + "/check.cjs");
trace.unsubscribe(handlers);
proc.exitCode = count === 1 ? result : 50 + count;`,
      ["templates/check.cjs", "templates/child.cjs"],
    ),
  600_000,
);

it.each([
  ["single.cjs", 'const trace = require("node:diagnostics_channel").tracingChannel("module.require");'],
  [
    "main.mjs",
    `import {createRequire} from "node:module";
    import {tracingChannel} from "node:diagnostics_channel";
    const require = createRequire(import.meta.url);
    const trace = tracingChannel("module.require");`,
  ],
])(
  "traces only subscribed calls to the same builtin in %s",
  (file, setup) =>
    compare(
      file,
      setup +
        `
const path = require("node:path");
let argument = 0;
const events = [];
const handlers = { start(ctx) { events.push([argument, ctx]); }, end(ctx) { events.push([argument, ctx]); } };
trace.subscribe(handlers);
const again = require("node:path", ++argument);
trace.unsubscribe(handlers);
require("node:path");
process.exitCode = events.length === 2 && events[0][0] === 1 && events[0][1] === events[1][1] &&
  events[0][1].id === "node:path" && events[0][1].parentFilename.endsWith("/${file}") &&
  events[0][1].result === path && path === again ? 23 : 50 + events.length;`,
    ),
  600_000,
);
