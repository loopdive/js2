// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9717 — modules of Node that a program can load, though js2 has little of what is behind them.

import { expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
import dgram from "node:dgram";
import dns, { promises } from "node:dns";
import * as dnsPromises from "node:dns/promises";
import https from "node:https";
import tls from "node:tls";
import v8 from "node:v8";
const show = (name, value) => console.log(name + ": " + value);
const failing = (name, run) => {
  try { run(); show(name, "no error"); } catch (error) { show(name, [error.name, error.code, error.message].join(" ")); }
};
show("promises", promises.lookup === dnsPromises.lookup);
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
  expect(node.lines.length).toBe(9);
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});

it.each([
  ["dns", "promises", "internal/dns/promises"],
  ["fs/promises", "cp", "fs"],
  ["fs/promises", "mkdtempDisposable", "internal/fs/rimraf"],
  ["fs/promises", "readLines", "internal/fs/streams"],
  ["fs/promises", "readableWebStream", "internal/webstreams/readablestream"],
])("#9717 `%s` comes with what `%s` loads at its first use", (id, member, file) => {
  const { files } = shippedFiles(SHIPPED_LIBRARY, new Map([[id, "all"]]), (name) => name === member);
  expect(files.map(({ id }) => id)).toContain(file);
});
