// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { END } from "../scripts/node/lib/commonjs.mts";
import { outputOf } from "../scripts/node/lib/output.mts";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { endingOf } from "../scripts/node/tests/measure.mts";
import { GuestLibrary, runGuest } from "./helpers/node-guest.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-output-")));
const file = join(root, "main.cjs");
const library = new GuestLibrary(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

function graph(body: string) {
  writeFileSync(file, body);
  return loadTestGraph(file, root, library);
}

function run(body: string) {
  const g = graph(body);
  expect(g.missingModules).toEqual([]);
  expect(g.unverified).toEqual([]);
  const { files, entryKey } = g.script!.whole();
  return runGuest(files[entryKey]!);
}

it("matches native output bytes, write offsets, encodings and callback order", () => {
  const actual = run(`"use strict";
const fs = require("node:fs");
const assert = require("node:assert");
const {stdout,stderr} = process;
const order = [];
assert.strictEqual(stdout.fd,1);
assert.strictEqual(stderr.fd,2);
assert.strictEqual(stdout,require("node:process").stdout);
assert.strictEqual(stdout.write("start",() => order.push("first")),true);
order.push("sync");
const bytes = Buffer.from([1,0,255,0xe2,0x82,0xac,10,2]);
stdout.write(bytes.subarray(1,4));
assert.strictEqual(fs.writeSync(1,bytes,4,3),3);
stderr.write("ff0065","hex",()=>order.push("second"));
assert.strictEqual(fs.writevSync(2,[Buffer.from("one"),Buffer.from("two")]),6);
process.on("exit",()=>{assert.strictEqual(order.join(","),"sync,first,second");stdout.write("\\n"+order.join(","));});
`);
  const native = spawnSync(process.execPath, [file]);
  expect(native.status).toBe(0);
  expect(actual.reason).toBeNull();
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  const order: number[] = [];
  endingOf(actual.log, (fd, bytes) => {
    order.push(fd);
    (fd === 1 ? stdout : stderr).push(bytes);
  });
  expect(order).toEqual([1, 1, 1, 2, 2, 2, 1]);
  expect(Buffer.concat(stdout)).toEqual(native.stdout);
  expect(Buffer.concat(stderr)).toEqual(native.stderr);
});

it("reports non-seekable output and keeps unsupported input visible", () => {
  const result = run(`const fs=require("fs");
  try { fs.writeSync(1,"invalid",1); } catch (e) { fs.writeSync(2,e.code); }
  try { fs.readSync(0,Buffer.alloc(1)); } catch {}`);
  expect(result.log.map(outputOf)).toEqual([{ fd: 2, bytes: Buffer.from("ESPIPE") }]);
  expect(result.reason).toContain("operations on a standard stream");
});

it("distinguishes known members on the installed streams from unknown members", () => {
  expect(graph("process.stdout.write(String(process.stdout.fd));process.stderr.end();").unverified).toEqual([]);
  expect(graph("process.stderr.unknownMethod();").unverified).toContain(
    "js2's process says nothing about stderr.unknownMethod",
  );
});

it("keeps split TAP plans and end markers on their own channels", () => {
  const skip = "1..0 # Skipped: Windows only";
  const clean = END + "null";
  const { log, reason } = run(`
    process.stderr.write(${JSON.stringify(skip + "\n")});
    process.stdout.write(${JSON.stringify(clean + "\n")});
    process.stdout.write("1..0 # ");
    process.stdout.write("Skipped: Windows only\\n");
  `);
  expect(reason).toBeNull();
  expect(endingOf(log).ending).toBeDefined();
  expect(endingOf([...log.slice(0, 2), clean]).skipped).toBeUndefined();
  expect(endingOf([...log, clean])).toEqual({ skipped: skip });
  expect(endingOf([...log, END + JSON.stringify("failed")])).toEqual({ ending: "failed" });
  expect(() => outputOf(log[0] + "!")).toThrow("malformed");
});
