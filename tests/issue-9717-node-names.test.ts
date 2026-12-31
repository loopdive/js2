// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9717 — modules of Node that a program can load, though js2 has little of what is behind them.

import { expect, it } from "vitest";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const SECURE = `
import https from "node:https";
import tls from "node:tls";
const show = (name, value) => console.log(name + ": " + value);
const failing = (name, run) => {
  try { run(); show(name, "no error"); } catch (error) { show(name, [error.name, error.code, error.message].join(" ")); }
};
const names = (modules) => {
  for (const [name, module] of Object.entries(modules))
    show(name, Object.keys(module).filter((key) => key !== "default").sort().join());
};
names({ https, tls });
show("agent", [new https.Agent({ keepAlive: true }).defaultPort, https.globalAgent.protocol, https.Agent.name].join());
show("tls", [tls.DEFAULT_MIN_VERSION, tls.DEFAULT_MAX_VERSION, tls.CLIENT_RENEG_LIMIT].join());
show("identity", tls.checkServerIdentity("a.example", { subject: { CN: "b" }, subjectaltname: "DNS:b.example" })?.message);
`;

const OTHERS = `
import dgram from "node:dgram";
import dns from "node:dns";
import * as dnsPromises from "node:dns/promises";
import v8 from "node:v8";
import wt from "node:worker_threads";
const show = (name, value) => console.log(name + ": " + value);
const failing = (name, run) => {
  try { run(); show(name, "no error"); } catch (error) { show(name, [error.name, error.code, error.message].join(" ")); }
};
const names = (modules) => {
  for (const [name, module] of Object.entries(modules))
    show(name, Object.keys(module).filter((key) => key !== "default").sort().join());
};
names({ dgram, dns, dnsPromises, v8, wt });
show("main", [wt.isMainThread, wt.parentPort, wt.workerData, wt.threadId].join());
show("env", String(wt.SHARE_ENV));
failing("worker", () => new wt.Worker(1));
failing("lookup", () => dns.lookup("x", 1));
failing("order", () => dns.setDefaultResultOrder("x"));
show("order", dns.getDefaultResultOrder());
dns.lookup("127.0.0.1", (error, address, family) => show("address", [error, address, family].join()));
show("dns", dns.NOTFOUND);
`;

const FILES = `
import { cp, mkdir, mkdtempDisposable, open, readdir, rm, writeFile } from "node:fs/promises";
await mkdir("from/a", { recursive: true });
await writeFile("from/a/lines", "one\\ntwo\\n");
await cp("from", "to", { recursive: true });
console.log((await readdir("to")).join());
const lines = await open("to/a/lines");
for await (const line of lines.readLines()) console.log("line " + line);
const bytes = await open("to/a/lines");
for await (const chunk of bytes.readableWebStream()) console.log("bytes " + chunk.byteLength);
await bytes.close();
await rm("to", { recursive: true });
const directory = await mkdtempDisposable("temporary-");
await directory.remove();
console.log((await readdir(".")).join());
`;

it.each([
  ["https and tls", SECURE],
  ["dgram, dns, v8 and worker_threads", OTHERS],
  ["fs/promises without fs", FILES],
])("#9717 a WASI command can load %s", { timeout: 1_800_000 }, async (_names, program) => {
  const { wasi, node } = await runOnWasiAndNode(program);
  expect(node.lines.length).toBeGreaterThan(3);
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});
