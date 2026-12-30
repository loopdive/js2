// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { evaluation } from "../scripts/node-tests/eval-command.mts";
import { withGuestMap } from "../scripts/node-tests/guest-package-map.mts";
import { evalFlags } from "../src/shared/contracts/eval-command.js";
import { nodeCommandsApart } from "./helpers/child-compile.js";
import { frames, program } from "./helpers/command-frames.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-live-map-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cwd = "/app";
const filename = "/maps/map.json";
const execArgv = ["--experimental-package-map=link/map.json", "--eval", "process.exitCode = require('dep');"];
const file = "/bin/js2";
const command = { args: ["/main.cjs"], selfSpawn: file };
const message = (packageMap?: unknown, args = execArgv) =>
  program(JSON.stringify({ file, cwd, args: [file, ...args], envPairs: [], packageMap }));
const map = (url: string) => ({
  filename,
  source: JSON.stringify({
    packages: {
      app: { url: "../app", dependencies: { dep: "lib" } },
      lib: { url },
    },
  }),
});
mkdirSync(join(root, "app"));
writeFileSync(join(root, "main.cjs"), "module.exports=1;");
for (const value of [17, 23]) {
  const dir = join(root, "lib " + value);
  mkdirSync(dir);
  writeFileSync(join(dir, "index.js"), "module.exports=" + value + ";");
}

it("rejects ambiguous registrations, malformed snapshots and outside symlinks", async () => {
  const binary = await message();
  const version = { cwd, execArgv, binary, packageMap: map("../lib%2017") };
  const fixed = { cwd, execArgv, binary };
  for (const childEvaluations of [
    [version, version],
    [version, fixed],
    [fixed, version],
    [{ ...version, execArgv: ["-e", ""] }],
  ]) {
    expect(() => frames(binary, { ...command, childEvaluations })).toThrow(/childEvaluations/);
  }
  for (const name of ["x", "/a/../b", "//app", "/./x", "/x\0y", "/"]) {
    expect(() => evaluation(root, { ...version, packageMap: { filename: name, source: "{}" } })).toThrow(/canonical/);
  }
  symlinkSync(tmpdir(), join(root, "escape"), "dir");
  await expect(withGuestMap(root, map("../escape"), async () => {})).rejects.toThrow("Outside the command root");
});

it.skipIf(!process.allowedNodeEnvironmentFlags.has("--experimental-package-map"))(
  "selects different linked packages for one command and checks the guest's real path",
  { timeout: 1200000 },
  async () => {
    const first = map("../lib%2017");
    const second = map("file:///lib%2023");
    const children = [first, second].map((packageMap) => ({ cwd, execArgv, packageMap }));
    const programs = await nodeCommandsApart(root, "main.cjs", children);
    expect(existsSync(join(root, "maps"))).toBe(false);
    for (const { command } of programs) {
      const response = async (data?: unknown, args?: string[]) =>
        JSON.parse(frames(await message(data, args), command)[0]!);
      expect(await response()).toEqual({ readMap: "/app/link/map.json", out: 0, err: 0 });
      expect(await response(first)).toMatchObject({ status: 17 });
      expect(await response(second)).toMatchObject({ status: 23 });
      expect(await response(first, ["-e", execArgv[2]!])).toMatchObject({ denied: true });
      for (const wrong of [
        null,
        {},
        { ...first, filename: "/other/map.json" },
        { ...second, source: second.source + " " },
      ])
        expect(await response(wrong)).toMatchObject({ denied: true });
    }
  },
);

it("parses quoted NODE_OPTIONS separately from explicit loader flags", () => {
  const options = '--experimental-package-map="/test dir/map.json" --preserve-symlinks';
  const args = ["-e", "require('dep')"];
  expect(evalFlags(args, options)).toMatchObject({ mapName: "/test dir/map.json", preserveSymlinks: true });
  expect(evalFlags(["--no-preserve-symlinks", ...execArgv], options)).toMatchObject({
    mapName: "link/map.json",
    preserveSymlinks: false,
  });
  expect(evalFlags(args, '--experimental-package-map "/a\\\"b"').mapName).toBe('/a"b');
  for (const invalid of [
    '--experimental-package-map="x',
    "--experimental-package-map",
    "--require=unknown",
    "-e x",
    "x\0y",
  ])
    expect(() => evalFlags(execArgv, invalid)).toThrow();
});

it.skipIf(!process.allowedNodeEnvironmentFlags.has("--experimental-package-map"))(
  "selects maps from NODE_OPTIONS and warns once at the first executed lookup",
  { timeout: 1200000 },
  async () => {
    const source = `
      if(process.execArgv.length !== 2 || process.execArgv[0] !== "-e") throw Error("execArgv");
      if(!process.env.NODE_OPTIONS.includes("map ")) throw Error("env");
      let count = 0;
      const emit = process.emitWarning;
      process.emitWarning = function(message, type, ...args) {
        if (type === "ExperimentalWarning" && message.startsWith("Package maps ")) count++;
        return emit.call(process, message, type, ...args);
      };
      function unused() { return require("dep"); }
      require("path");
      if(count !== 0) throw Error("eager warning");
      const name = require.resolve("dep");
      if(count !== 1 || require.cache[name]) throw Error("lookup");
      const value = require("dep");
      if(count !== 1 || require("dep") !== value) throw Error("repeat");
      process.exitCode = value;
    `;
    const execArgv = ["-e", source];
    const children = [17, 23].map((value) => {
      const file = "map " + value + ".json";
      writeFileSync(
        join(root, file),
        JSON.stringify({
          packages: {
            app: { url: "./app", dependencies: { dep: "lib" } },
            lib: { url: "./lib%20" + value },
          },
        }),
      );
      return {
        cwd,
        execArgv,
        nodeOptions: (value === 17 ? "--no-warnings " : "") + '--experimental-package-map="../' + file + '"',
      };
    });
    const commands = await nodeCommandsApart(root, "main.cjs", children);
    expect(commands.map(({ target }) => target)).toEqual(["standalone", "linear"]);
    for (const { command } of commands) {
      const launch = async (nodeOptions: string) =>
        frames(
          await program(
            JSON.stringify({
              file,
              cwd,
              args: [file, ...execArgv],
              envPairs: ["NODE_OPTIONS=" + nodeOptions],
            }),
          ),
          command,
        );
      for (const [index, child] of children.entries()) {
        // The port omits empty streams. This child writes only to stderr.
        const [header, stderr] = await launch(child.nodeOptions);
        const info = JSON.parse(header!);
        expect(info, stderr).toMatchObject({ status: index ? 23 : 17, out: 0, err: Buffer.byteLength(stderr!) });
        if (index) expect(stderr?.match(/ExperimentalWarning: Package maps/g)).toHaveLength(1);
        else expect(stderr).toBe("");
      }
      for (const options of ["", children[0]!.nodeOptions + " ", "--require=unknown"])
        expect(JSON.parse((await launch(options))[0]!)).toMatchObject({ denied: true });
    }
  },
);
