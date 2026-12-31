// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9717 — modules of Node that a program can load, though js2 has little of what is behind them.

import { expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
import dgram from "node:dgram";
import dns from "node:dns";
import * as dnsPromises from "node:dns/promises";
import https from "node:https";
import tls from "node:tls";
import v8 from "node:v8";
const show = (name, value) => console.log(name + ": " + value);
const failing = (name, run) => {
  try { run(); show(name, "no error"); } catch (error) { show(name, [error.name, error.code, error.message].join(" ")); }
};
for (const [name, module] of Object.entries({ dgram, dns, dnsPromises, https, tls, v8 }))
  show(name, Object.keys(module).filter((key) => key !== "default").sort().join());
show("agent", [new https.Agent({ keepAlive: true }).defaultPort, https.globalAgent.protocol, https.Agent.name].join());
show("tls", [tls.DEFAULT_MIN_VERSION, tls.DEFAULT_MAX_VERSION, tls.CLIENT_RENEG_LIMIT].join());
show("identity", tls.checkServerIdentity("a.example", { subject: { CN: "b" }, subjectaltname: "DNS:b.example" })?.message);
failing("lookup", () => dns.lookup("x", 1));
failing("order", () => dns.setDefaultResultOrder("x"));
show("order", dns.getDefaultResultOrder());
dns.lookup("127.0.0.1", (error, address, family) => show("address", [error, address, family].join()));
`;

it("#9717 a WASI command can load the modules by name", { timeout: 1_800_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(node.lines.length).toBe(13);
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});

it.each([
  ["cp", "fs"],
  ["mkdtempDisposable", "internal/fs/rimraf"],
  ["readLines", "internal/fs/streams"],
  ["readableWebStream", "internal/webstreams/readablestream"],
])("#9717 `fs/promises` comes with what `%s` loads at its first use", (member, file) => {
  const { files } = shippedFiles(SHIPPED_LIBRARY, new Map([["fs/promises", "all"]]), (name) => name === member);
  expect(files.map(({ id }) => id)).toContain(file);
});
