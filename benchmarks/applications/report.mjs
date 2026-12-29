import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { arch, cpus, platform, release } from "node:os";
import { join } from "node:path";
import { inputs } from "./measure.mjs";
import { scenarios, sha } from "./setup.mjs";

export const targets = ["node", "standalone", "linear"];
const positive = (x) => Number.isFinite(x) && x > 0;
const rounds = 5;

function child(args, path) {
  const result = spawnSync(process.execPath, args, {
    env: { ...process.env, NODE_ENV: "production" },
    stdio: "inherit",
    timeout: 900000,
    killSignal: "SIGKILL",
  });
  if (result.error?.code === "ETIMEDOUT") return { status: "timeout" };
  if (result.status !== 0) return { status: "failed", error: "Worker exited without a result" };
  return JSON.parse(readFileSync(path));
}

function build(dir, name, target) {
  const data = child(
    ["--max-old-space-size=7000", "--import", "tsx", join(import.meta.dirname, "build.mjs"), dir, name, target],
    join(dir, name + "-" + target + ".json"),
  );
  if (data.stage) {
    console.error(name, target, data.error);
    return { status: data.stage === "threw" ? "failed" : "unsupported", error: data.stage };
  }
  return data;
}

function execute(dir, name, target, seed, mode) {
  return child(
    [join(import.meta.dirname, "worker.mjs"), dir, name, target, String(seed), mode],
    join(dir, name + "-" + target + "-" + mode + ".json"),
  );
}

export function runScenario(dir, name, seed, verify) {
  const rows = [];
  for (const target of targets) {
    console.log("Checking", name, target);
    const row = { name, target };
    rows.push(row);
    if (target !== "node") {
      if (rows[0].status !== "verified") {
        Object.assign(row, { status: "failed", error: "No reference" });
        continue;
      }
      Object.assign(row, build(dir, name, target));
      if (row.status) continue;
    }
    Object.assign(row, execute(dir, name, target, seed, "verify"));
  }
  if (verify) return rows;
  for (let n = 0; n < rounds; n++) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[(i + n) % rows.length];
      if (row.status !== "verified") continue;
      const sample = execute(dir, name, row.target, seed, "sample");
      if (sample.status) {
        Object.assign(row, sample);
        delete row.runs;
      } else (row.runs ??= []).push(sample);
    }
  }
  return rows;
}

export function report(names, versions, seed, verify, rows) {
  return {
    version: 1,
    sourceSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim(),
    at: new Date().toISOString(),
    node: process.version,
    cpu: cpus()[0].model,
    os: [platform(), release(), arch()].join(" "),
    compiler: "prepared-ir",
    flags: { optimize: false, unsupportedCode: "throw", NODE_ENV: "production" },
    seed,
    verify,
    versions,
    names,
    inputs: Object.fromEntries(
      names.map((name) => {
        const order = inputs(name, seed);
        return [name, { count: order.length, orderSha: sha(JSON.stringify(order)) }];
      }),
    ),
    rows,
  };
}

function validRun(r) {
  return (
    [r.firstUs, r.setupMs, r.idleBytes, r.peakBytes, r.repeats].every(positive) &&
    Array.isArray(r.samplesUs) &&
    r.samplesUs.length === 9 &&
    r.samplesUs.every(positive)
  );
}

export function validate(data, names) {
  if (
    data.version !== 1 ||
    !Number.isInteger(data.seed) ||
    typeof data.verify !== "boolean" ||
    !/^[a-f0-9]{40}$/.test(data.sourceSha) ||
    !names.length ||
    new Set(names).size !== names.length ||
    data.rows.length !== names.length * targets.length ||
    data.names.join() !== names.join()
  )
    throw new Error("Invalid report");
  for (const name of names) {
    const order = inputs(name, data.seed);
    if (
      !Object.hasOwn(scenarios, name) ||
      data.inputs[name].count !== order.length ||
      data.inputs[name].orderSha !== sha(JSON.stringify(order)) ||
      scenarios[name].some((dep) => !data.versions[dep])
    )
      throw new Error("Invalid inputs for " + name);
    const rows = data.rows.filter((row) => row.name === name);
    const reference = rows.find((row) => row.target === "node");
    for (const target of targets) {
      const row = rows.find((row) => row.target === target);
      if (!row) throw new Error("Missing " + name + " " + target);
      if (row.status === "verified") {
        if (
          reference.status !== "verified" ||
          !/^[a-f0-9]{64}$/.test(row.digest) ||
          row.digest !== reference.digest ||
          row.passed !== order.length ||
          (target !== "node" && ![row.bytes, row.compileMs].every(positive))
        )
          throw new Error("Unverified output for " + name);
        if (!data.verify && row.runs?.length === rounds && row.runs.every(validRun)) continue;
        if (!data.verify) throw new Error("Incomplete measurements for " + name);
      } else if (!["divergent", "unsupported", "timeout", "failed"].includes(row.status))
        throw new Error("Unknown status");
      if (row.runs !== undefined) throw new Error("Unexpected measurements for " + name);
    }
  }
}
