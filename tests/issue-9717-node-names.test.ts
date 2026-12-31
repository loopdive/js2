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
import cp from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import * as dnsPromises from "node:dns/promises";
import v8 from "node:v8";
import vm from "node:vm";
import wt from "node:worker_threads";
const show = (name, value) => console.log(name + ": " + value);
const failing = (name, run) => {
  try { run(); show(name, "no error"); } catch (error) { show(name, [error.name, error.code, error.message].join(" ")); }
};
const names = (modules) => {
  for (const [name, module] of Object.entries(modules))
    show(name, Object.keys(module).filter((key) => key !== "default").sort().join());
};
names({ cp, dgram, dns, dnsPromises, v8, vm, wt });
show("main", [wt.isMainThread, wt.parentPort, wt.workerData, wt.threadId].join());
show("env", String(wt.SHARE_ENV));
show("context", vm.isContext({}));
failing("isContext", () => vm.isContext(1));
failing("exec", () => cp.exec(1));
failing("spawn", () => cp.spawn(""));
failing("worker", () => new wt.Worker(1));
failing("lookup", () => dns.lookup("x", 1));
failing("order", () => dns.setDefaultResultOrder("x"));
show("order", dns.getDefaultResultOrder());
dns.lookup("127.0.0.1", (error, address, family) => show("address", [error, address, family].join()));
show("dns", dns.NOTFOUND);
`;

it.each([
  ["https and tls", SECURE],
  ["child_process, dgram, dns, v8, vm and worker_threads", OTHERS],
])("#9717 a WASI command can load %s", { timeout: 1_800_000 }, async (_names, program) => {
  const { wasi, node } = await runOnWasiAndNode(program);
  expect(node.lines.length).toBeGreaterThan(4);
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});
