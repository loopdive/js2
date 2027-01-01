// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { COMMONJS_LOAD } from "../src/node/library/generated/commonjs.js";
import { own } from "../src/node/library/library-text.js";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { CHECKOUT } from "../scripts/node/tests/fetch.mjs";
import { runCommand } from "../src/threads.js";
import { compileProjectApart } from "./helpers/child-compile.js";

it("ships the prepared loader and leaves diagnostics unloaded for a plain require", () => {
  expect(COMMONJS_LOAD).toBe(own(new NodeLibrary(CHECKOUT), "commonjs-load"));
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

it("traces nested loads, repeated hits and failures like native Node in both WASI commands", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-require-trace-")));
  try {
    mkdirSync(join(root, "templates"));
    const entry = join(root, "main.cjs");
    writeFileSync(join(root, "templates/check.cjs"), check);
    writeFileSync(join(root, "templates/child.cjs"), 'exports.path = require("node:path");');
    writeFileSync(
      entry,
      `
const proc = require("node:process");
const fs = require("node:fs");
const dir = proc.argv[2];
fs.mkdirSync(dir);
for (const name of ["check.cjs", "child.cjs"]) fs.copyFileSync("templates/" + name, dir + "/" + name);
proc.exitCode = require("./" + dir + "/check.cjs");`,
    );
    const native = spawnSync(process.execPath, ["main.cjs", "native"], { cwd: root, encoding: "utf8" });
    expect(native.status, native.stderr).toBe(23);
    const result = await compileProjectApart(entry, {
      target: "standalone",
      environment: "wasi",
      platform: "node",
      besideLinear: true,
      prefer: "quick-build",
      skipSemanticDiagnostics: true,
      emitWat: false,
      resolve: { projectRoot: root, guestCommonJs: ["templates/check.cjs", "templates/child.cjs"] },
    });
    for (const [index, image] of [result, result.linear!].entries()) {
      expect(image.success, JSON.stringify(image.errors)).toBe(true);
      expect(runCommand(image.binary, { args: ["/main.cjs", "guest" + index], preopens: { "/": root } })).toBe(
        native.status,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 600_000);
