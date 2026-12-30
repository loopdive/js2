// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { resolvedProgram } from "../scripts/lib/resolved-program.mjs";
import { buildCompiledImports } from "../src/runtime.js";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { compile, compileProject } from "../src/index.js";
import { packageEntryCompileOptions } from "./dogfood/package-entry-harness.mjs";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { shippedModule } from "../src/node-library/shipped-modules.js";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { resolveProject } from "../src/project-resolution.js";

it("admits only file modules from the system library when storage is private", () => {
  for (const name of ["fs", "node:fs", "fs/promises", "node:fs/promises"]) {
    expect(shippedModule(name, false)).toBeUndefined();
    expect(shippedModule(name, false, true)).toBe(name.replace(/^node:/, ""));
  }
  for (const name of ["node:test", "http", "node:net"]) {
    expect(shippedModule(name, false, true)).toBeUndefined();
    expect(shippedModule(name, true)).toBe(name.replace(/^node:/, ""));
  }
});

it("refuses private storage on a WASI command before linking", async () => {
  const result = await compile("console.log(1)", { target: "wasi", privateFs: true });
  expect(result.success).toBe(false);
  expect(result.errors.some(({ message }) => message.includes("privateFs"))).toBe(true);
});

it("provides global to the public Node capability check", async () => {
  const built = await compile("export function run(): number { return global === globalThis ? 1 : 0; }", {
    target: "standalone",
    platform: "node",
  });
  expect(built.success, JSON.stringify(built.errors)).toBe(true);
  const { instance } = await WebAssembly.instantiate(built.binary!, {});
  expect((instance.exports.run as () => number)()).toBe(1);
});

it("exposes the Node alias to an in check without a bare global read", async () => {
  const built = await compile('export function run(): number { return "global" in globalThis ? 1 : 0; }', {
    target: "standalone",
    platform: "node",
  });
  expect(built.success, JSON.stringify(built.errors)).toBe(true);
  const { instance } = await WebAssembly.instantiate(built.binary!, {});
  expect((instance.exports.run as () => number)()).toBe(1);
});

it("preserves an earlier dependency's replacement of the Node global alias", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-node-global-setup-"));
  try {
    const entry = join(root, "main.ts");
    writeFileSync(entry, 'import "./setup.mjs"; export function run(): number { return Number(global); }');
    writeFileSync(
      join(root, "setup.mjs"),
      'Object.defineProperty(globalThis, "glob" + "al", { value: 42, writable: true });',
    );
    const built = await compileProject(entry, { allowJs: true, target: "standalone", platform: "node" });
    expect(built.success, JSON.stringify(built.errors)).toBe(true);
    const { instance } = await WebAssembly.instantiate(built.binary!, {});
    expect((instance.exports.run as () => number)()).toBe(42);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("installs the Node global alias once and respects shadowing", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-node-global-"));
  try {
    const entry = join(root, "main.mjs");
    writeFileSync(
      entry,
      `
      import { value } from "./dep.cjs";
      function shadow(global) { return global; }
      export function run() {
        if (shadow(17) !== 17 || global !== globalThis || value !== globalThis.global) return 0;
        globalThis.global = 42;
        return global;
      }`,
    );
    writeFileSync(join(root, "dep.cjs"), "exports.value = global;");
    const names = [{ name: "run", arity: 0 }];
    const ordinary = await resolvedProgram(root, entry, names);
    expect(ordinary.files[moduleFile("global")]).toBeUndefined();
    const program = await resolvedProgram(root, entry, names, { platform: "node" });
    const build = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!build.ok) throw new Error(build.error);
    const { instance } = await WebAssembly.instantiate(build.binary, {});
    const exports = instance.exports as Record<string, () => number>;
    exports.__module_init?.();
    expect(exports.run()).toBe(42);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps private storage opt-in when an ES dependency rebuilds a CommonJS entry", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-fs-entry-"));
  try {
    const entry = join(root, "entry.js");
    writeFileSync(join(root, "package.json"), '{"type":"commonjs"}');
    writeFileSync(entry, 'const read = require("./check.cjs").read; module.exports = read + require("./extra.cjs");');
    writeFileSync(join(root, "check.cjs"), 'exports.read = typeof require("node:fs/promises").readFile;');
    writeFileSync(join(root, "extra.cjs"), 'module.exports = require("./value.mjs").value;');
    writeFileSync(join(root, "value.mjs"), "export const value = 2;");
    for (const privateFs of [false, true]) {
      const { program, failures } = resolveProject(entry, { target: "standalone", privateFs });
      expect(failures).toEqual([]);
      const linked = await withNodeModules(program, { privateFs });
      expect(Object.hasOwn(linked.files, moduleFile("fs/promises"))).toBe(privateFs);
      expect(Object.values(program.guestFiles ?? {}).includes("/check.cjs")).toBe(privateFs);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps the default CommonJS graph free of private storage", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-fs-default-"));
  try {
    const entry = join(root, "main.mjs");
    writeFileSync(entry, 'import check from "./check.cjs"; export function run() { return check(); }');
    writeFileSync(join(root, "check.cjs"), 'module.exports = () => typeof require("node:fs/promises").readFile;');
    const exports = [{ name: "run", arity: 0 }];
    const ordinary = await resolvedProgram(root, entry, exports);
    const isolated = await resolvedProgram(root, entry, exports, { privateFs: true });
    expect(ordinary.files[moduleFile("fs/promises")]).toBeUndefined();
    expect(isolated.files[moduleFile("fs/promises")]).toBeDefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(["/build/machine.js", "../outside.js", "./../outside.js"])("does not grant a URL to %s", async (entry) => {
  const files = { [entry]: "export function run() { return import.meta.url.length; }" };
  const result = await compilePreparedBenchmark({ files, entry, privateFs: true }, { target: "standalone" });
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("import.meta.url") });
});

it.each([
  { ["/" + "ü".repeat(128)]: "long" },
  { "/tmp": "file" },
  { "/fixture": { text: "", mode: -1 } },
  { "/fixture": { text: "", mode: 0o1000 } },
  { "/fixture": { text: "", mode: 0.5 } },
  { "/a": "file", "/a/b": "nested" },
  { "/../secret": "x" },
])("rejects ambiguous guest files", async (privateFs) => {
  const result = await compile("console.log(1)", { target: "standalone", privateFs });
  expect(result.success).toBe(false);
  expect(result.errors.some(({ message }) => message.includes("privateFs"))).toBe(true);
});

it("keeps disk names private after key rebasing and TypeScript erasure", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-filenames-"));
  try {
    const { projectGuestFiles } = await import("../src/project-resolution.js");
    const file = join(root, "main.ts");
    const paths = projectGuestFiles(
      root,
      new Map([
        [file, "./rebased/main.ts"],
        [join(root, "../other.ts"), "./other.ts"],
      ]),
    );
    expect(paths).toEqual({ "./rebased/main.ts": "/main.ts" });
    writeFileSync(file, 'export function run():number { return import.meta.filename === "/main.ts" ? 1 : 0; }');
    const result = await compileProject(file, { target: "standalone", privateFs: true, platform: "node" });
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as () => number)()).toBe(1);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

it("creates ordinary mutable metadata for the virtual module only", async () => {
  const files = {
    "entry.ts": 'import { check } from "./@scope/a +b.js"; export function run():number { return check(); }',
    "@scope/a +b.js": `export function check() {
      const first = import.meta;
      if (first.url !== "file:///@scope/a%20+b.js" || first.filename !== "/@scope/a +b.js" || first.dirname !== "/@scope") return 0;
      if (Object.getPrototypeOf(first) !== null) return 1;
      first.url = "new";
      return import.meta.url === "new" ? 2 : 3;
    }`,
  };
  const entry = "entry.ts";
  const build = await compilePreparedBenchmark({ files, entry, privateFs: true }, { target: "standalone" });
  if (!build.ok) throw new Error(build.error);
  const { instance } = await WebAssembly.instantiate(build.binary, {});
  const exports = instance.exports as Record<string, () => number>;
  exports.__module_init?.();
  expect(exports.run()).toBe(2);
  const plain = await compilePreparedBenchmark({ files, entry }, { target: "standalone" });
  expect(plain).toMatchObject({ ok: false, error: expect.stringContaining("import.meta.url") });
});

// This integration test compiles the Node library, including the shared fs and os bindings.
it("shares a private filesystem across imports in one instance only", { timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-files-"));
  const file = basename(root) + ".txt";
  try {
    const entry = join(root, "main.ts");
    writeFileSync(
      entry,
      `
      import { homedir } from "node:os";
      import { writeFileSync, readFileSync, statSync } from "node:fs";
      import { present } from "./check.cjs";
      export function run(write: number): number {
        if (import.meta.filename !== "/main.ts") return -1;
        if (readFileSync("/input.txt").length !== 7 || readFileSync("/input.txt", "utf8") !== "Grüße") return -2;
        if ((statSync("/input.txt").mode & 0o777) !== 0o644) return -3;
        const tool = statSync("/bin/tool");
        if ((tool.mode & 0o777) !== 0o755 || !tool.isFile()) return -4;
        if (statSync("/bin").isFile() || readFileSync("/bin/tool", "utf8") !== "Grüße") return -5;
        if ((statSync("/no-access").mode & 0o777) !== 0) return -6;
        const path = homedir() + "${file}";
        if (write) writeFileSync(path, "ok", {flag: "wx"});
        return present() ? readFileSync(path, "utf8").length : 0;
      }`,
    );
    writeFileSync(
      join(root, "check.cjs"),
      `
      const { existsSync } = require("fs");
      exports.present = () => existsSync("${file}");`,
    );
    await yieldToRpc();
    // This test checks module resolution and instance isolation. Skip optional optimization passes.
    const build = await compileProject(entry, {
      ...packageEntryCompileOptions("stylelint", {
        "/input.txt": "Grüße",
        "/bin/tool": { text: "Grüße", mode: 0o755 },
        "/no-access": { text: "", mode: 0 },
      }),
      prefer: "quick-build",
    });
    if (!build.success) throw new Error(JSON.stringify(build.errors));
    const module = await WebAssembly.compile(build.binary);
    for (const { module: name, name: key } of WebAssembly.Module.imports(module)) {
      expect(name).toBe("env");
      expect(["__date_now", "__monotonic_now", "__wake_after"]).toContain(key);
    }
    function start() {
      const imports = buildCompiledImports(build, { dateNow: Date.now });
      const instance = new WebAssembly.Instance(module, imports);
      imports.setInstance(instance);
      return instance.exports.run as (slot: number) => number;
    }
    const first = start();
    expect(first(0)).toBe(0);
    expect(first(1)).toBe(2);
    expect(start()(0)).toBe(0);
    expect(first(0)).toBe(2);
    expect(existsSync(file)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
