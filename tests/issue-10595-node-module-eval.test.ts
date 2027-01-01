// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { evaluation } from "../scripts/node-tests/eval-command.mts";
import { nodeCommands } from "../scripts/node-tests/wasi-command.mts";
import { resolveProject } from "../src/project-resolution.js";
import { evalFlags } from "../src/shared/contracts/eval-command.js";
import { frames, launch as launchRequest } from "./helpers/command-frames.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-eval-esm-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cwd = "/文 #";
const dir = join(root, cwd);
mkdirSync(dir);
writeFileSync(join(root, "entry.cjs"), "module.exports=1;");
const meta = "[import.meta.dirname,import.meta.filename,import.meta.url,import.meta.main]";
writeFileSync(join(dir, "dep.mjs"), "export const dep=" + meta + ";");
writeFileSync(join(dir, "parent.cjs"), "module.exports=module.parent.filename;");
const code = `import { dep } from "./dep.mjs";
import { createRequire } from "node:module";
const url=import.meta.url;
const read=createRequire(url);
const parent=read("./parent.cjs");
console.log(JSON.stringify([${meta},dep,parent,typeof require,typeof exports,process.cwd()]));
process.exitCode=31;`;
const execArgv = ["--input-type", "module", "--eval", code];

function request(args: string[], directory = cwd) {
  const file = "/bin/js2";
  return launchRequest({ file, cwd: directory, args: [file, ...args], envPairs: [] });
}

it("reserves the right virtual entry without consuming eval text as a flag", () => {
  expect(evalFlags(["-e", "--input-type=module"]).inputType).toBeUndefined();
  expect(evalFlags(["--input-type=commonjs", "-e", ""], "--input-type=module").inputType).toBe("commonjs");
  expect(evalFlags(["-e", ""], "--input-type module").inputType).toBe("module");
  for (const bad of ["--input-type", "--input-type=", "--input-type=unknown"])
    expect(() => evaluation(root, { cwd, execArgv: [bad, "-e", ""] })).toThrow();
  const { file } = evaluation(root, { cwd, execArgv });
  const resolve = { projectRoot: root, moduleEval: code };
  const settings = { target: "standalone", environment: "wasi", platform: "node", resolve } as const;
  const graph = resolveProject(file, settings);
  expect(graph.failures).toEqual([]);
  expect(graph.options?.resolve?.moduleEval).toBeUndefined();
  expect(graph.fileKeys.has(join(dir, "dep.mjs"))).toBe(true);
  expect(resolveProject(file, { ...settings, resolve: { ...resolve, commonJsEval: "" } }).failures).toHaveLength(1);
  expect(existsSync(file)).toBe(false);
  const occupied = join(root, "occupied");
  mkdirSync(occupied);
  writeFileSync(join(occupied, "[eval1].mjs"), "");
  expect(() => evaluation(root, { cwd: "/occupied", execArgv })).toThrow(/reserve/);
});

it("preserves Node eval and dependency metadata on both WASI targets", { timeout: 300000 }, async () => {
  const native = spawnSync(process.execPath, execArgv, { cwd: dir, encoding: "utf8" });
  expect(native.status, native.stderr).toBe(31);
  const expected = native.stdout.replaceAll(pathToFileURL(root).href, "file://").replaceAll(root, "");
  const registered = await request(execArgv);
  const wrong = await request(["--input-type=commonjs", ...execArgv.slice(2)]);
  const commands = await nodeCommands(root, "entry.cjs", [{ cwd, execArgv }]);
  expect(commands.map((c) => c.target)).toEqual(["standalone", "linear"]);
  for (const { command } of commands) {
    const [, out, err, header] = frames(registered, command);
    expect(JSON.parse(header!)).toMatchObject({ status: native.status });
    expect(err).toBe("");
    expect(out).toBe(expected);
    expect(JSON.parse(frames(wrong, command)[0]!)).toMatchObject({ denied: true });
  }
});

it.skipIf(!process.allowedNodeEnvironmentFlags.has("--experimental-package-map"))(
  "uses ES export conditions and rejects a transitive link failure before evaluating any body",
  { timeout: 420000 },
  async () => {
    const directory = "/app";
    mkdirSync(join(root, "app"));
    mkdirSync(join(root, "pkg"));
    writeFileSync(
      join(root, "pkg/package.json"),
      JSON.stringify({ type: "module", exports: { import: "./ok.js", require: "./wrong.cjs" } }),
    );
    writeFileSync(join(root, "pkg/ok.js"), "export default 29;");
    writeFileSync(join(root, "pkg/wrong.cjs"), "throw Error('wrong condition');");
    writeFileSync(join(root, "app/reexport.mjs"), 'export { default } from "absent";');
    writeFileSync(
      join(root, "map.json"),
      JSON.stringify({ packages: { app: { url: "./app", dependencies: { dep: "lib" } }, lib: { url: "./pkg" } } }),
    );
    const args = ["--no-warnings", "--experimental-package-map=../map.json", "--input-type=module", "-e"];
    const children = [
      "import x from 'dep';process.exitCode=x;",
      "console.log('unreachable');import './reexport.mjs';",
    ].map((s) => ({ cwd: directory, execArgv: [...args, s] }));
    children.push({
      cwd: directory,
      execArgv: args.map((arg) => arg.replace("map.json", "missing.json")).concat("import 'dep';"),
    });
    const commands = await nodeCommands(root, "entry.cjs", children);
    expect(commands.map((c) => c.target)).toEqual(["standalone", "linear"]);
    for (const [i, child] of children.entries()) {
      const native = spawnSync(process.execPath, child.execArgv, { cwd: join(root, directory), encoding: "utf8" });
      expect(native.status).toBe(i === 0 ? 29 : 1);
      const bytes = await request(child.execArgv, directory);
      for (const { command } of commands) {
        const [, out, data, header] = frames(bytes, command);
        expect(JSON.parse(header!)).toMatchObject({ status: native.status });
        expect(out).toBe("");
        if (i) {
          const details =
            i === 1 ? ["ERR_MODULE_NOT_FOUND", "absent"] : ["ERR_PACKAGE_MAP_INVALID", "ENOENT", "missing.json"];
          for (const detail of details) {
            expect(native.stderr).toContain(detail);
            expect(data).toContain(detail);
          }
          expect(data).not.toContain("js2-map-");
          expect(data).not.toContain(root);
        } else expect(data).toBe("");
      }
    }
  },
);
