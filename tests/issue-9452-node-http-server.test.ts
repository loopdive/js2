// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9452: the parts of examples/http-server that do not need Node's checkout. The whole server takes minutes to compile;
// `examples/http-server/bench.mts` compares its answers with Node's.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { compileMulti } from "../src/index.js";
import { wrapExports } from "../src/runtime.js";
import { HOST_CLOCK } from "./helpers/prepared-stdout.js";

const example = new URL("../examples/http-server/", import.meta.url);

it("the host's clock says when a timer of the program runs", async () => {
  const program = `
import { advance } from "./clock.js";
const { setTimeout, clearTimeout } = globalThis;
const log = [];
setTimeout(() => {
  log.push("first at " + Date.now());
  setTimeout(() => log.push("inner at " + Date.now()), 0);
}, 50);
setTimeout(() => log.push("second at " + Date.now()), 80);
clearTimeout(setTimeout(() => log.push("never"), 60));
export function turn(time) { return advance(time); }
export function read() { return log.join(); }`;
  const files = { "./clock.js": readFileSync(new URL("clock.js", example), "utf8"), "./entry.js": program };
  const compiled = await compileMulti(files, "./entry.js", { allowJs: true, ir: true, target: "standalone" });
  expect(compiled.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(compiled.binary, HOST_CLOCK);
  const { turn, read } = wrapExports(instance) as { turn(time: number): number; read(): string };
  expect([turn(10), read()]).toEqual([40, ""]);
  expect([turn(70), read()]).toEqual([10, "first at 70,inner at 70"]);
  expect([turn(100), read()]).toEqual([-1, "first at 70,inner at 70,second at 100"]);
}, 60_000);

it("the gateway hands connections of the host to the server", async () => {
  vi.stubEnv("PORT", "18452");
  createRequire(import.meta.url)(new URL("gateway.cjs", example).pathname);
  const { httpGateway: gateway } = globalThis as any;
  gateway.open(1);
  gateway.write(
    1,
    'POST /products HTTP/1.1\r\nHost: a\r\nConnection: close\r\nContent-Length: 25\r\n\r\n{"name":"Hat","cents":99}',
  );
  await vi.waitFor(() => expect(gateway.isClosed(1)).toBe(true));
  const answer = gateway.read(1);
  expect(answer).toMatch(/^HTTP\/1\.1 201 Created\r\n/);
  expect(answer).toMatch(/\{"id":3,"name":"Hat","cents":99\}$/);
  expect(gateway.read(1)).toBe("");
  expect(gateway.forget(1)).toBe(true);
}, 20_000);
