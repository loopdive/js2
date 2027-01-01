// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { resolveProject } from "../src/project-resolution.js";
import { withWorkerFiles } from "../src/ir-option/project-workers.js";
import { runCommand } from "../src/threads.js";
import { compileProjectApart } from "./helpers/child-compile.js";

const temporary: string[] = [];
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "js2-workers-")));
  temporary.push(dir);
  const root = join(dir, "root");
  mkdirSync(join(root, "jobs"), { recursive: true });
  const entry = join(root, "main.cjs");
  const options = {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    besideLinear: true,
    skipSemanticDiagnostics: true,
    emitWat: false,
    prefer: "quick-build",
    resolve: { projectRoot: root, workerDirectories: ["/jobs"] },
  } as const;
  return { dir, root, entry, options };
}

it("deduplicates guest filenames and excludes missing files, eval strings and links out of the project", () => {
  const { dir, root, entry, options } = project();
  writeFileSync(join(dir, "outside.cjs"), "throw Error('outside')");
  symlinkSync("../outside.cjs", join(root, "link.cjs"));
  writeFileSync(join(root, "jobs/task.cjs"), "module.exports=1;");
  writeFileSync(join(root, "eval.cjs"), "module.exports=2;");
  writeFileSync(
    entry,
    `
    const {Worker}=require("worker_threads");
    new Worker("./task.cjs");
    new Worker("/jobs/task.cjs");
    new Worker("./eval.cjs",{eval:true});
    new Worker("./link.cjs");
    new Worker("./missing.cjs");
  `,
  );
  const linked = withWorkerFiles(resolveProject(entry, options), options).workerFiles!;
  expect(Object.keys(linked.programs)).toEqual(["/jobs/task.cjs"]);
  expect(Object.values(linked.paths)).toEqual(["/jobs/task.cjs", "/jobs/task.cjs"]);
  expect(linked.source.texts).toEqual(["./eval.cjs"]);
  expect(linked.source.unknown).toHaveLength(2);
});

it(
  "starts a linked CommonJS Worker after chdir with a fresh module cache and no guest source files",
  { timeout: 900000 },
  async () => {
    const { dir, root, entry, options } = project();
    writeFileSync(join(root, "jobs/dep.cjs"), "module.exports={value:2};");
    writeFileSync(
      join(root, "jobs/task.cjs"),
      `
    const {parentPort,workerData,isMainThread}=require("node:worker_threads");
    const proc=require("node:process");
    const dep=require("./dep.cjs");
    parentPort.postMessage([workerData+dep.value,isMainThread,proc.cwd().endsWith("/jobs"),
      proc.argv[1].endsWith("/jobs/task.cjs"),proc.argv[2],proc.env.VALUE,proc.execArgv.join(","),
      proc.env.JS2_WASI_CWD].join("|"));`,
    );
    writeFileSync(
      entry,
      `
    const {Worker: Start}=require("worker_threads");
    const proc=require("node:process");
    require("./jobs/dep.cjs").value=17;
    proc.chdir("jobs");
    proc.exitCode=90;
    const name="./task.cjs";
    let received=false;
    const job=new Start(name,{workerData:40,env:{VALUE:"hé",JS2_WASI_SPAWN_FD:"2147483646"},argv:["arg"],execArgv:[]});
    job.on("message",m=>{ received=m==="42|false|true|true|arg|hé||"; });
    job.on("exit",code=>{ proc.exitCode=code===0&&received?23:91; });`,
    );
    const native = spawnSync(process.execPath, [entry], { cwd: root, env: {}, encoding: "utf8", timeout: 30000 });
    expect([native.status, native.stderr]).toEqual([23, ""]);
    const result = await compileProjectApart(entry, options);
    expect(result.errors).toEqual([]);
    const guest = join(dir, "guest");
    mkdirSync(join(guest, "jobs"), { recursive: true });
    for (const image of [result, result.linear!]) {
      expect(image.success).toBe(true);
      expect(runCommand(image.binary, { args: ["/main.cjs"], preopens: { "/": guest } })).toBe(native.status);
    }
  },
);
