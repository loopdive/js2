// #6910: a program that no host tells its environment sees a `process.env` without members.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

const DEV = `(function () {
  exports.va = function () { return process.env.ISSUE_6910; };
  exports.vb = function () { var u = process.env.ISSUE_6910_UNSET; return typeof u + ":" + (u === undefined); };
  exports.vc = function () { var e = process.env; return typeof e.ISSUE_6910 + ":" + (e.ISSUE_6910 === "x"); };
  exports.vd = function () { return process.platform; };
  exports.ve = function () { return (process.env.ISSUE_6910 === undefined ? 1 : 0) + (process.env.ISSUE_6910_UNSET === undefined ? 2 : 0); };
})();`;

async function run(): Promise<{ ex: Record<string, () => unknown>; imports: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "issue-6910-"));
  writeFileSync(join(dir, "dev.js"), DEV);
  const reexport = ["va", "vb", "vc", "vd", "ve"]
    .map((n) => `export function ${n}() { return dev.${n}(); }`)
    .join("\n");
  writeFileSync(join(dir, "main.js"), `import dev from "./dev.js";\n${reexport}\n`);
  const result = await compileProject(join(dir, "main.js"), {
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    target: "standalone",
  });
  expect(result.success, result.errors.map((e) => e.message).join("; ")).toBe(true);
  const imports = buildCompiledImports(result);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  imports.setInstance?.(instance);
  (instance.exports as { __module_init?: () => void }).__module_init?.();
  const names = WebAssembly.Module.imports(new WebAssembly.Module(result.binary)).map((i) => i.name);
  return { ex: wrapCompiledExports(result, instance) as Record<string, () => unknown>, imports: names };
}

describe("#6910 process.env", () => {
  process.env.ISSUE_6910 = "x"; // ISSUE_6910_UNSET is never set

  it("a host-free --target standalone build keeps the empty stand-in", async () => {
    const { ex, imports } = await run();
    expect(ex.ve!()).toBe(3); // both keys undefined: the stand-in has no members
    expect(imports).not.toContain("__get_process_env");
  });
});
