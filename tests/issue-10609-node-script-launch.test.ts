// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { commandChildren } from "../src/wasi/host/command-children.js";
import { runCommand } from "../src/threads.js";
import { nodeCommandsApart } from "./helpers/child-compile.js";
import { frames, launch as launchRequest, program } from "./helpers/command-frames.js";

const file = "/bin/js2";
const cwd = "/jobs";
const script = "./echo.cjs";
const execArgv = ["--preserve-symlinks"];
const launch = { cwd, script, execArgv };

it("matches only the registered option prefix, directory, spelling and environment", async () => {
  const binary = await program("");
  const child = { ...launch, binary };
  const command = { args: ["/parent.cjs"], selfSpawn: file, childScripts: [child] };
  const args = [file, ...execArgv, script, "-e"];
  const envPairs = [
    "JS2_WASI_CWD=wrong",
    "JS2_WASI_EXEC_ARGV=bad",
    "JS2_WASI_TOTAL_MEMORY=1",
    "JS2_WASI_SPAWN_FD=12",
    "JS2_WASI_EVAL=ignored",
    "EXAMPLE=yes",
  ];
  const request = { file, args, cwd, envPairs };
  const [, out, err, header] = frames(await launchRequest(request), command);
  expect(JSON.parse(header!)).toMatchObject({ status: 19, signal: null });
  expect(out!.split("\0").filter(Boolean).sort()).toEqual([
    "EXAMPLE=yes",
    "JS2_WASI_CWD=/jobs",
    'JS2_WASI_EXEC_ARGV=["--preserve-symlinks"]',
    "JS2_WASI_EXEC_PATH=/bin/js2",
  ]);
  expect(err).toBe("!");
  for (const delta of [
    { cwd: "/" },
    { args: [file, script] },
    { args: [file, ...execArgv, "echo.cjs"] },
    { envPairs: ["NODE_PRESERVE_SYMLINKS=1"] },
    { op: "start", streams: ["pipe", "pipe", "pipe"] },
  ]) {
    const [result] = frames(await launchRequest({ ...request, ...delta }), command);
    expect(JSON.parse(result!).denied).toBe(true);
  }
  for (const delta of [
    { cwd: "jobs" },
    { cwd: "/jobs/.." },
    { script: "-e" },
    { script: "/" },
    { execArgv: ["--eval", "x"] },
    { execArgv: ["--experimental-package-map=map.json"] },
    {},
  ])
    expect(() => runCommand(binary, { ...command, childScripts: [child, { ...child, ...delta }] })).toThrow();
});

it(
  "shares a linked graph across CLI and environment launches and inherits the active directory",
  { timeout: 900000 },
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-script-")));
    try {
      const jobs = join(root, "jobs");
      mkdirSync(jobs);
      writeFileSync(join(jobs, "dep.cjs"), "module.exports={};");
      symlinkSync("dep.cjs", join(jobs, "alias.cjs"));
      writeFileSync(
        join(jobs, "echo.cjs"),
        `
      const proc = require("node:process");
      if (require("./dep.cjs") === require("./alias.cjs")) throw Error("cache");
      if (proc.cwd() !== "/jobs" || proc.argv.join("|") !== "/bin/js2|/jobs/echo.cjs|-e") throw Error("paths");
      const flag = proc.env.NODE_PRESERVE_SYMLINKS === "1" ? "" : "--preserve-symlinks";
      if (proc.execArgv.join("|") !== flag || proc.env.JS2_WASI_CWD !== undefined) throw Error("metadata");
      if (proc.env.JS2_WASI_TOTAL_MEMORY !== undefined || require("node:os").totalmem() !== ${totalmem()}) throw Error("memory");
      proc.stdout.write("out");
      proc.stderr.write("err");
      proc.exitCode=42;
    `,
      );
      writeFileSync(
        join(root, "parent.cjs"),
        `
      const {spawn,spawnSync} = require("node:child_process");
      const args=["--preserve-symlinks","./echo.cjs","-e"];
      const first=spawnSync(process.execPath,args,{cwd:"/jobs",encoding:"utf8"});
      if(first.status!==42||first.stdout!=="out"||first.stderr!=="err")throw Error(JSON.stringify([first.status,first.stdout,first.stderr]));
      const fs=require("node:fs");
      const {cwd}=process;
      process.chdir("..");
      if(cwd()!=="/")throw Error("root");
      process.chdir("jobs");
      if(cwd()!=="/jobs")throw Error("stale cwd "+cwd());
      fs.mkdirSync("dir");
      fs.writeFileSync("dir/one","guest");
      fs.renameSync("dir/one","dir/two");
      fs.symlinkSync("dir","link","dir");
      if(fs.readlinkSync("link")!=="dir"||fs.realpathSync.native("link/two")!=="/jobs/dir/two")throw Error("link");
      process.chdir("link");
      if(cwd()!=="/jobs/dir"||fs.readFileSync("two","utf8")!=="guest")throw Error("read");
      for(const [name,code] of [["two","ENOTDIR"],["missing","ENOENT"]]){
        try { process.chdir(name); throw Error("changed"); }
        catch(e){ if(e.code!==code||e.syscall!=="chdir"||e.path!==cwd()||e.dest!==name)throw e; }
      }
      process.chdir("..");
      if(cwd()!=="/jobs"||fs.realpathSync.native(".")!=="/jobs")throw Error("parent");
      const inherited=spawnSync(process.execPath,args,{encoding:"utf8"});
      if(inherited.status!==42)throw Error("inherited "+inherited.stderr);
      process.exitCode=90;
      const child=spawn(process.execPath,args.slice(1),{env:{NODE_PRESERVE_SYMLINKS:"1"}});
      let out="", err="";
      child.stdout.on("data",chunk=>{out+=chunk});
      child.stderr.on("data",chunk=>{err+=chunk});
      child.on("close",(code,signal)=>{
        if(code===42&&!signal&&out==="out"&&err==="err")process.exitCode=23;
      });
    `,
      );
      const children = [launch, { cwd, script, preserveSymlinksEnv: true }];
      const linked = await nodeCommandsApart(root, "parent.cjs", children, undefined, { allowAsyncSpawn: true });
      expect(linked.map((x) => x.target)).toEqual(["standalone", "linear"]);
      for (const { binary, command, target } of linked) {
        expect(command.childScripts[0]!.binary === command.childScripts[1]!.binary).toBe(true);
        for (const allowChildTCP of [false, true]) {
          const guest = join(root, target, String(allowChildTCP));
          mkdirSync(join(guest, "jobs"), { recursive: true });
          expect(runCommand(binary, { ...command, allowChildTCP, preopens: { "/": guest } })).toBe(23);
          expect(readFileSync(join(guest, "jobs/dir/two"), "utf8")).toBe("guest");
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("checks the host's concurrency limit before copying a second image", () => {
  const family = (maxChildren: number) =>
    commandChildren(createRequire(import.meta.url), process.execPath, 'require("node:fs").readFileSync(3)', 5000, {
      maxChildren,
    });
  for (const limit of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
    expect(() => family(limit)).toThrow(/maxChildren/);
  const children = family(1);
  try {
    expect(children.start(() => new Uint8Array(1), ["ignore", "ignore", "ignore"]).pid).toBeGreaterThan(0);
    expect(
      children.start(() => {
        throw new Error("unexpected copy");
      }, ["ignore", "ignore", "ignore"]),
    ).toEqual({ error: -11 });
  } finally {
    children.close();
  }
}, 15000);
