// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runCommand } from "../src/threads.js";
import { nodeCommandsApart } from "./helpers/child-compile.js";

async function compare(file: string, program: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-import-trace-")));
  try {
    writeFileSync(join(root, file), program);
    writeFileSync(join(root, "other.mjs"), "export const n = 42;");
    const native = spawnSync(process.execPath, [file], { cwd: root, encoding: "utf8" });
    expect(native.status, native.stderr).toBe(23);
    const images = await nodeCommandsApart(root, file, []);
    expect(images.map(({ target }) => target)).toEqual(["standalone", "linear"]);
    for (const { binary, command, target } of images) expect(runCommand(binary, command), target).toBe(native.status);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

it("traces dynamic builtin aliases and a package failure with the guest parent URL", { timeout: 300_000 }, () =>
  compare(
    "main.mjs",
    `
import { tracingChannel } from "node:diagnostics_channel";
import path from "node:path";
const trace = tracingChannel("module.import");
const events = [];
const record = name => context => events.push([name, context]);
const handlers = { start: record("start"), end: record("end"), error: record("error"),
  asyncStart: record("asyncStart"), asyncEnd: record("asyncEnd") };
const request = flag => import(flag ? "path" : "node:path");
trace.subscribe(handlers);
const sentinel = Error("getter");
let invalid;
try { await import("path", { get with() { throw sentinel; } }); } catch (error) { invalid = error; }
if (invalid !== sentinel || events.length) throw Error("validation before tracing");
const a = await request(true);
const b = await request(false);
let err;
try { await import("@js2-no-package/miss") } catch (error) { err = error; }
trace.unsubscribe(handlers);
let reads = 0;
const c = await import("path", { get with() { reads++; return {}; } });
if (reads !== 1) throw Error("attribute reads");
if (await import("node:path", { with: { other: "x" } }) !== a) throw Error("cached attributes");
let failure;
try { await import("node:path", { with: { type: "json" } }); } catch (error) { failure = error; }
if (!(failure instanceof TypeError) || failure.code !== "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE") throw Error("type");
if (a !== b || a !== c || a.default !== path || a.sep !== "/") throw Error("wrong builtin");
if (!err || err.code !== "ERR_MODULE_NOT_FOUND") throw Error("wrong error");
const order = events.map(item => item[0]).join(",");
const success = "start,end,asyncStart,asyncEnd";
if (order !== [success, success, "start,end,error,asyncStart,asyncEnd"].join(",")) throw Error(order);
const x = events[0][1], y = events[4][1], z = events[8][1];
if (x === y || x.url !== "path" || y.url !== "node:path" || z.url !== "@js2-no-package/miss" ||
    z.error !== err || x.result !== a || y.result !== b) throw Error("context");
for (let i = 0; i < events.length; i++) {
  const ctx = events[i][1];
  if (Object.getPrototypeOf(ctx) !== null || ctx.parentURL !== import.meta.url ||
      ctx !== (i < 4 ? x : i < 8 ? y : z)) throw Error("identity");
}
process.exitCode = 23;
`,
  ),
);

it("keeps the require loader private and mixes local and builtin choices without tracing", { timeout: 300_000 }, () =>
  compare(
    "main.cjs",
    `
const path = require("node:path");
async function run() {
  let error;
  try { await import("path", { with: { other: "x" } }); } catch (e) { error = e; }
  if (!(error instanceof TypeError) || error.code !== "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED") throw Error("attributes");
  const x = await import("path");
  const y = await import("node:path", { with: { other: "x" } });
  if (x.default !== path || x !== y || x.sep !== "/") throw Error("path");
  if ("__cjs_load" in x) throw Error("internal loader");
  const pick = flag => import(flag ? "./other.mjs" : "node:os");
  const local = await pick(true), os = await pick(false);
  if (local.n !== 42 || typeof os.platform !== "function") throw Error("choice");
  process.exitCode = 23;
}
run().catch(error => { console.error(error.message); process.exitCode = 4; });
`,
  ),
);
