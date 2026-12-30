// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { compileProject, ModuleResolver } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";
import { projectGuestPaths } from "../src/resolve/keyed-project-graph.js";
import { printed } from "./helpers/commands-with-threads.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const temp = realpathSync(mkdtempSync(join(tmpdir(), "js2-guest-paths-")));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const root = join(temp, "app");
mkdirSync(join(root, "lib"), { recursive: true });
function write(name: string, text: string) {
  const file = join(root, name);
  writeFileSync(file, text);
  return file;
}

const entry = write(
  "main.cjs",
  `
  const read = require("./lib/nested.cjs");
  const names = { __dirname, __filename };
  console.log(names.__dirname, names.__filename, read(), require.resolve("./lib/only"));
`,
);
write("lib/nested.cjs", 'module.exports = () => __dirname + ":" + __filename;');
write("lib/only.js", 'throw Error("must-not-evaluate");');

it("looks up the physical root only once and only for a module that can read a path", () => {
  const resolver = new ModuleResolver(root, { target: "wasi" });
  const lookup = vi.spyOn(resolver, "canonicalize");
  const paths = projectGuestPaths(root, resolver);
  expect(paths(entry, "console.log(42);")).toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();
  expect(paths(entry, "__dirname")?.filename).toBe("/main.cjs");
  expect(paths(join(root, "lib", "nested.cjs"), "__filename")?.filename).toBe("/lib/nested.cjs");
  expect(lookup).toHaveBeenCalledTimes(1);
});

const nested = write("lib/entry.mjs", 'import paths from "../common.cjs"; console.log(paths());');
const helper = write(
  "common.cjs",
  'module.exports = () => [__filename, __dirname, require.resolve("./lib/only")].join(" ");',
);

function nodeOutput(file: string) {
  return execFileSync(process.execPath, [file], { encoding: "utf8" })
    .replaceAll(root + sep, "/")
    .replaceAll(root, "/")
    .replaceAll(sep, "/");
}

for (const target of ["wasi", "linear"] as const) {
  const options = {
    target,
    environment: "wasi",
    ir: true,
    skipSemanticDiagnostics: true,
    prefer: "quick-build",
  } as const;
  const cases = [
    { file: entry, expected: "/ /main.cjs /lib:/lib/nested.cjs /lib/only.js\n", build: options },
    {
      file: nested,
      expected: "/common.cjs / /lib/only.js\n",
      build: { ...options, platform: "node" as const, resolve: { projectRoot: relative(process.cwd(), root) } },
    },
  ];
  it.each(cases)(
    `matches Node paths on ${target} for $file`,
    async ({ file, expected, build }) => {
      const native = nodeOutput(file);
      expect(native).toBe(expected);
      const { fileKeys, failures } = resolveProject(file, build);
      expect(failures).toEqual([]);
      expect(fileKeys.has(join(root, "lib", "only.js"))).toBe(false);
      await yieldToRpc();
      const result = await compileProject(file, build);
      expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
      expect(Buffer.from(result.binary).includes(Buffer.from(root))).toBe(false);
      expect(printed(result.binary)).toBe(native);
    },
    120_000,
  );
}

it("reads escaped wrapper names even without a require and respects lexical bindings", () => {
  const file = write(
    "read.js",
    String.raw`console.log(\u005f_filename, ((\u005f_dirname) => \u005f_dirname)("local"));`,
  );
  const { program } = resolveProject(file, { target: "wasi" });
  expect(program.files[program.entry]).toContain('console.log("/read.js", (');
  expect(program.files[program.entry]).toContain(String.raw`=> \u005f_dirname`);
});

it("keeps the wrapper out of ES modules, pages and standalone programs without private files", () => {
  const source = "console.log(__filename, __dirname);";
  const cjs = write("plain.cjs", source);
  const esm = write("plain.mjs", source);
  for (const [file, options] of [
    [esm, { target: "wasi" }],
    [cjs, { target: "wasi", platform: "web" }],
    [cjs, { target: "standalone" }],
  ] as const) {
    const { program } = resolveProject(file, options);
    expect(program.files[program.entry]).toBe(source);
  }
});

it("keeps a path lookup outside the project unresolved and out of the graph", () => {
  const outside = write("../other.js", "throw Error('outside');");
  const file = write("outside.cjs", 'console.log(__filename, require.resolve("../other"));');
  const { program, fileKeys } = resolveProject(file, { target: "wasi" });
  expect(fileKeys.has(outside)).toBe(false);
  expect(program.files[program.entry]).toContain('"/outside.cjs", require.resolve("../other")');
});

it("uses the canonical root for private files and leaves the implicit boundary unchanged", () => {
  const alias = join(temp, "alias");
  symlinkSync(root, alias, "junction");
  const options = { target: "standalone", privateFs: true } as const;
  const implicit = resolveProject(nested, options);
  expect(implicit.program.guestFiles?.[implicit.fileKeys.get(helper)!]).toBeUndefined();
  const { program, fileKeys, failures } = resolveProject(nested, { ...options, resolve: { projectRoot: alias } });
  expect(failures).toEqual([]);
  expect(program.guestFiles?.[program.entry]).toBe("/lib/entry.mjs");
  expect(program.guestFiles?.[fileKeys.get(helper)!]).toBe("/common.cjs");
  expect(fileKeys.has(join(root, "lib", "only.js"))).toBe(false);
});

it("rejects a root that excludes the physical entry before walking imports", async () => {
  const alias = join(root, "lib", "alias.cjs");
  symlinkSync(helper, alias, "file");
  const options = { target: "wasi", resolve: { projectRoot: join(root, "lib") } } as const;
  expect(resolveProject(alias, options).fileKeys.size).toBe(0);
  const result = await compileProject(alias, options);
  expect(result.success).toBe(false);
  expect(result.errors[0]?.message).toContain("resolve.projectRoot");
});

it("uses the declared project directory to resolve tsconfig paths from a nested entry", () => {
  const projectRoot = join(root, "typed");
  mkdirSync(join(projectRoot, "bin"), { recursive: true });
  write("typed/tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@shared": ["./shared.ts"] } } }));
  const shared = write("typed/shared.ts", "export const answer = 42;");
  const file = write("typed/bin/main.ts", 'import { answer } from "@shared"; console.log(answer);');
  for (const consumerDrivenBarrels of [false, true]) {
    const graph = resolveProject(file, { resolve: { projectRoot, consumerDrivenBarrels } });
    expect(graph.failures).toEqual([]);
    expect(graph.program.entry).toBe("./bin/main.ts");
    expect(graph.fileKeys.get(shared)).toBe("./shared.ts");
  }
});
