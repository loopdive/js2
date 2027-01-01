// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { evaluation } from "../scripts/node-tests/eval-command.mts";
import { nodeCommandsApart } from "./helpers/child-compile.js";
import { runCommand } from "../src/threads.js";
import { resolveProject } from "../src/project-resolution.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-eval-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = join(root, "work");
mkdirSync(dir);
writeFileSync(join(dir, "lib.cjs"), "module.exports=17;");
const cwd = "/work";
const source = `const value=require("./lib.cjs");
if (require.resolve("./lib.cjs")!=="/work/lib.cjs" || typeof require.main!=="undefined") throw Error("base");
if (process.cwd()!=="/work" || __filename!=="[eval]" || __dirname!==".") throw Error("paths");
if (process.argv.join("|")!=="/bin/js2|ok" || process.execArgv[2]!==process._eval || process.execArgv[1]!=="-e") throw Error("argv");
if (process.env.JS2_WASI_EVAL!==undefined) throw Error("metadata");
process.exitCode=value;`;
const execArgv = ["--no-warnings", "-e", source];
const entry = join(dir, "[eval].cjs");

it("resolves the synthetic parent without writing a script or mounting the directory", () => {
  const project = resolveProject(entry, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root, commonJsEval: source },
  });
  expect(project.failures).toEqual([]);
  expect(project.options?.resolve?.commonJsEval).toBeUndefined();
  expect([...project.fileKeys.keys()]).toContain(join(dir, "lib.cjs"));
  expect(existsSync(entry)).toBe(false);
  expect(resolveProject(entry, { resolve: { commonJsEval: source } }).failures[0]?.message).toContain("commonJsEval");
});

it("checks flags, virtual paths and symlink boundaries before compiling", () => {
  symlinkSync(tmpdir(), join(root, "outside"), "dir");
  for (const path of ["../work", "/outside", "/work/../work"])
    expect(() => evaluation(root, { cwd: path, execArgv })).toThrow();
  for (const flags of [["--inspect", "-e", ""], ["-e"], ["--experimental-package-map", "-e", ""], ["-e", "a\0b"]])
    expect(() => evaluation(root, { cwd, execArgv: flags })).toThrow();
  expect(evaluation(root, { cwd, execArgv: ["--eval", ""] }).source).toBe("");
});

it(
  "launches precisely the registered source and keeps data arguments out of the key",
  { timeout: 600000 },
  async () => {
    writeFileSync(
      join(root, "app.cjs"),
      `
    const { spawnSync } = require("node:child_process");
    const flags = ${JSON.stringify(execArgv)};
    const child = spawnSync(process.execPath,[...flags,"ok"], {cwd:"/work",encoding:"utf8",env:{JS2_WASI_EVAL:"invalid"}});
    if (child.status!==17 || child.stderr!=="") throw Error("child");
    function rejected(args, cwd){
      try { spawnSync(process.execPath,args,{cwd}); }
      catch(e){ return e.code==="ERR_ACCESS_DENIED"; }
      return false;
    }
    if (!rejected(flags,"/") || !rejected(flags.slice(1),"/work") || !rejected(["--no-warnings","-e",flags[2]+" "],"/work")) throw Error("grant");
    process.exitCode=23;
  `,
    );
    const programs = await nodeCommandsApart(root, "app.cjs", [{ cwd, execArgv }]);
    expect(programs.map(({ target }) => target)).toEqual(["standalone", "linear"]);
    for (const { binary, command } of programs) {
      expect(runCommand(binary, command)).toBe(23);
      const child = command.childEvaluations[0]!;
      expect(() => runCommand(binary, { ...command, childEvaluations: [child, child] })).toThrow("childEvaluations");
      expect(() => runCommand(binary, { ...command, childEvaluations: [{ ...child, execArgv: ["-e"] }] })).toThrow(
        "childEvaluations",
      );
    }
    expect(existsSync(entry)).toBe(false);
  },
);
