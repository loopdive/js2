// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11036: an uncaught error of a program without an entry of its own reaches its host and ends no other callback. */
import { execFile } from "node:child_process";
import { expect, it } from "vitest";

const PROGRAM = `
import { setTimeout as later } from "node:timers";
later(() => { throw new Error("in a timer"); }, 10);
later(() => console.log("next timer"), 10);
later(() => {
  process.nextTick(() => { throw new Error("in a tick"); });
  process.nextTick(() => console.log("next tick"));
}, 30);
later(() => {
  void Promise.reject(new Error("rejected"));
  Promise.reject(new Error("caught")).catch(() => console.log("caught"));
}, 50);
later(() => console.log("end"), 70);
`;
// Prints what the host hears of, in place of ending.
const HOST = `for (const event of ["uncaughtException", "unhandledRejection"])
  process.on(event, (error) => console.log("host: " + error.message));`;

it("goes on after an uncaught error, and tells the host of each", { timeout: 300_000 }, async () => {
  const flags = ["--max-old-space-size=4500", "--import", `data:text/javascript,${encodeURIComponent(HOST)}`];
  const options = JSON.stringify({ target: "standalone", platform: "node", prefer: "quick-build" });
  const args = [...flags, "--import", "tsx", "tests/helpers/run-on-ir-path.ts", PROGRAM, options];
  const printed = await new Promise<string>((resolve, reject) => {
    const env = { ...process.env, JS2WASM_VALIDATE_PREPARED: "0" };
    execFile(process.execPath, args, { env }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
  const lines = printed.trim().split("\n").slice(0, -1);
  const ofHost = lines.filter((line) => line.startsWith("host: "));
  expect(ofHost).toEqual(["host: in a timer", "host: in a tick", "host: rejected"]);
  expect(lines.filter((line) => !ofHost.includes(line))).toEqual(["next timer", "next tick", "caught", "end"]);
});
