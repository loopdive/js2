// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { commandProcess } from "../src/node-library/command-process.js";
import { shippedModule } from "../src/node-library/shipped-modules.js";
import { commands } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

it("gives cluster a command environment without acquiring the test runner's streams", () => {
  for (const specifier of ["cluster", "node:cluster"]) {
    expect(shippedModule(specifier, true)).toBe("cluster");
    expect(shippedModule(specifier, false)).toBeUndefined();
  }
  for (const id of ["cluster", "child_process"]) {
    const uses = new Map([[id, new Set<string>()]]);
    const parts = commandProcess(uses)!.parts;
    expect(parts).toContain("process/environment");
    expect(parts).not.toContain("process/output");
    uses.set("test", new Set());
    expect(commandProcess(uses)!.parts).toContain("process/output");
  }
});

// Leave process implicit. Both argv and NODE_CLUSTER_SCHED_POLICY must reach the primary through its own import.
const program = `
import cluster, { isPrimary, isWorker, SCHED_NONE, SCHED_RR } from "node:cluster";
import same from "cluster";
console.log("primary", cluster === same, isPrimary, isWorker, cluster.setupPrimary === cluster.setupMaster);
console.log("policy", cluster.schedulingPolicy === SCHED_NONE, cluster.schedulingPolicy === SCHED_RR);
const worker = new cluster.Worker();
console.log("worker", worker.id, worker.state, Object.keys(cluster.workers).length);
cluster.on("setup", s => console.log("setup", s.exec, s.args.join(), s.silent, s.execArgv.join()));
cluster.setupPrimary({silent:true, execArgv:["--prof"]});
cluster.setupMaster({args:["second"]});
cluster.disconnect(() => console.log("disconnected"));
console.log("sync");`;

it("keeps the scheduling policy, cumulative settings and callback order of Node", async () => {
  const { binary } = await commands(program, {
    fileName: "main.mjs",
    target: "wasi",
    ir: true,
    skipSemanticDiagnostics: true,
  });
  const args = ["main.mjs", "first"];
  for (const policy of ["none", "rr"]) {
    const env = { NODE_CLUSTER_SCHED_POLICY: policy };
    const { stdout, stderr, status } = spawnSync(process.execPath, ["--input-type=module", "-e", program, ...args], {
      encoding: "utf8",
      env,
    });
    expect([status, stderr]).toEqual([0, ""]);
    expect(stdout).toContain("primary true true false true");
    expect(stdout).toContain(policy === "none" ? "policy true false" : "policy false true");
    expect(stdout).toContain("worker 0 none 0");
    expect(stdout).toContain(
      "sync\nsetup main.mjs first true --prof,--logfile=v8-%p.log\nsetup main.mjs second true --prof,--logfile=v8-%p.log\ndisconnected\n",
    );
    expect(await runWasiModule(binary, { args, env })).toEqual({ status, out: stdout, err: "" });
  }
}, 900_000);
