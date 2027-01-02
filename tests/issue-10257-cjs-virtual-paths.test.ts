// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { resolveProject } from "../src/project-resolution.js";
import { compileProject, ModuleResolver } from "../src/index.js";
import { resolveCjsLoaderGraph } from "../src/resolve/cjs-loader-graph.js";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project(text: string, entry = "lib/api.cjs") {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "js2-10257-")));
  roots.push(temp);
  const root = join(temp, "pkg");
  const file = join(root, entry);
  const add = (name: string, text: string) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  add(entry, text);
  add("lib/xhr-sync-worker.js", 'throw new Error("never-evaluate-the-target");');
  const graph = (privateFs: boolean | Record<string, string> = true, web = false) => {
    const resolver = new ModuleResolver(root, {
      target: "standalone",
      allowJs: true,
      ...(web ? { platform: "web" as const } : {}),
    });
    return resolveCjsLoaderGraph(file, root, resolver, { privateFs });
  };
  const loader = (privateFs = true, web = false) => graph(privateFs, web).files["./" + entry]!;
  return { root, file, add, graph, loader };
}

it("handles an exported CommonJS entry even without a require load", () => {
  const p = project(
    'module.exports = {__filename, __dirname, worker: require.resolve("./lib/xhr-sync-worker.js")};',
    "entry.cjs",
  );
  for (const privateFs of [true, false]) {
    const { program, failures } = resolveProject(p.file, { target: "standalone", privateFs });
    expect(failures).toEqual([]);
    const body = program.files[program.entry]!;
    expect(body).toContain("export default");
    for (const value of ["/entry.cjs", "/", "/lib/xhr-sync-worker.js"])
      expect(body.includes(JSON.stringify(value))).toBe(privateFs);
    expect(body.includes("require.resolve")).toBe(!privateFs);
    expect(JSON.stringify(program.files)).not.toContain("never-evaluate-the-target");
    expect(body).not.toContain(p.root);
  }
});

it.each(["__filename", "__dirname"])("does not turn a computed require of %s into a graph edge", (operand) => {
  const p = project(`module.exports = require(${operand});`, "entry.cjs");
  for (const privateFs of [false, true]) {
    const { program, failures, fileKeys } = resolveProject(p.file, { target: "standalone", privateFs });
    expect(failures).toEqual([]);
    expect([...fileKeys.keys()]).toEqual([p.file]);
    expect(program.files[program.entry]).not.toMatch(/\bimport\b/);
  }
});

it.each(["__filename", "(__dirname)"])("keeps a delete of the binding %s unsupported", (operand) => {
  const p = project(`module.exports = delete ${operand};`, "entry.cjs");
  expect(p.loader()).toBe(p.loader(false));
  const entry = (privateFs: boolean) => {
    const { program } = resolveProject(p.file, { target: "standalone", privateFs });
    return program.files[program.entry];
  };
  expect(entry(true)).toBe(entry(false));
});

it("still substitutes the receiver when deleting a property", () => {
  const p = project("module.exports = delete __filename.length;", "entry.cjs");
  expect(p.loader()).toContain('delete "/entry.cjs".length');
});

it("retains a replaced resolver and shadowed arguments in an exported entry", () => {
  const p = project(
    'require.resolve = () => "own"; module.exports = (__filename) => [__filename, require.resolve("./lib/xhr-sync-worker.js")];',
    "entry.cjs",
  );
  const { program } = resolveProject(p.file, { target: "standalone", privateFs: true });
  const body = program.files[program.entry]!;
  expect(body).toContain('require.resolve("./lib/xhr-sync-worker.js")');
  expect(body).not.toContain('"/entry.cjs"');
});

it("keeps virtual paths when an ES dependency rebuilds a CommonJS entry", () => {
  const p = project(
    'const read = require("./lib/check.cjs").read; module.exports = __filename + read + require("./extra.cjs");',
    "entry.js",
  );
  p.add("package.json", '{"type":"commonjs"}');
  p.add("lib/check.cjs", 'exports.read = __filename + require.resolve("./xhr-sync-worker.js");');
  p.add("extra.cjs", 'module.exports = require("./value.mjs").value;');
  p.add("value.mjs", "export const value = 2;");
  for (const privateFs of [true, false]) {
    const { program, failures } = resolveProject(p.file, { target: "standalone", privateFs });
    expect(failures).toEqual([]);
    expect(program.files[program.entry]!.includes('"/entry.js"')).toBe(privateFs);
    const body = program.files["./lib/check.cjs"]!;
    expect(body.includes('"/lib/check.cjs"')).toBe(privateFs);
    expect(body.includes('"/lib/xhr-sync-worker.js"')).toBe(privateFs);
    expect(JSON.stringify(program.files)).not.toContain("never-evaluate-the-target");
  }
});

it("resolves an actual worker filename, without loading or including the module", async () => {
  const p = project(`const worker=require.resolve("./xhr-sync-worker.js");
 const fields={__filename,__dirname};
 function shadow(require,__filename,__dirname){
   return require.resolve("./xhr-sync-worker.js")+__filename+__dirname;
 }
 module.exports=function(){
   if(shadow({resolve(){return "local";}},"a","b")!=="localab")return -1;
   if(fields.__filename!=="/lib/api.cjs"||fields.__dirname!=="/lib")return -2;
   return worker==="/lib/xhr-sync-worker.js"?1:-3;
 };`);
  const graph = p.graph({ "/lib/data.txt": "data" });
  const worker = createRequire(p.file).resolve("./xhr-sync-worker.js");
  expect(graph.fileKeys.has(worker)).toBe(false);
  expect(graph.files["./lib/api.cjs"]).toContain(JSON.stringify("/lib/xhr-sync-worker.js"));
  expect(JSON.stringify(graph.files)).not.toContain(p.root);
  expect(JSON.stringify(graph.files)).not.toContain("never-evaluate-the-target");
  expect(graph.projectResolutions["./lib/api.cjs"]).toBeUndefined();
  const key = graph.fileKeys.get(p.file)!;
  const driver = typedEntryProgram(
    "import probe from " + JSON.stringify(key) + "; export function run(){return probe();}",
    [{ name: "run", arity: 0 }],
  );
  const result = await compilePreparedBenchmark(
    { ...driver, files: { ...graph.files, ...driver.files }, projectResolutions: graph.projectResolutions },
    { target: "standalone" },
  );
  if (!result.ok) throw Error(result.error);
  const module = await WebAssembly.compile(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const { exports } = await WebAssembly.instantiate(module, {});
  const f = exports as Record<string, () => number>;
  f.__module_init?.();
  expect(f.run!()).toBe(1);
}, 60000);

it("uses Node's extension and package resolution and gives the root directory its virtual slash", () => {
  const p = project(
    'module.exports = [__dirname, __filename, require.resolve("./lib/xhr-sync-worker"),require.resolve("./lib/folder")];',
    "root.cjs",
  );
  p.add("lib/folder/package.json", '{"main":"loaded.cjs"}');
  p.add("lib/folder/loaded.cjs", "throw 42");
  const loader = p.loader();
  for (const path of ["/", "/root.cjs", "/lib/xhr-sync-worker.js", "/lib/folder/loaded.cjs"])
    expect(loader).toContain(JSON.stringify(path));
  expect(loader).not.toContain("unsupported");
  expect(JSON.stringify(p.graph().files)).not.toContain("throw 42");
});

it("leaves locally bound wrapper names alone", () => {
  const p = project(
    'function probe(require,__dirname,__filename){return [require.resolve("./xhr-sync-worker.js"),__dirname,__filename];} module.exports=probe;',
  );
  expect(p.loader()).toBe(p.loader(false));
  expect(p.loader()).not.toContain("/lib/xhr-sync-worker.js");
});

it.each([
  '"./missing"',
  '"../../pkg-elsewhere/out.js"',
  '"../../pkg/lib/xhr-sync-worker.js"',
  '"./escape.js"',
  '"node:fs"',
  '"package-name"',
  '"./xhr-sync-worker.js", options()',
])("keeps the original refusal for %s", (args) => {
  const p = project("module.exports=require.resolve(" + args + ");");
  const outside = p.add("../pkg-elsewhere/out.js", "throw 42");
  symlinkSync(outside, join(p.root, "lib/escape.js"));
  expect(p.loader()).toContain("__cjs_unsupported_require_resolve");
  expect(p.loader()).not.toContain(p.root);
  expect(p.loader()).toBe(p.loader(false));
});

it("never substitutes private wrapper names for web or ordinary graphs", () => {
  const p = project('module.exports=[require.resolve("./xhr-sync-worker.js"),__dirname,__filename];');
  const original = p.loader(false);
  for (const name of ["require_resolve", "__dirname", "__filename"])
    expect(original).toContain("__cjs_unsupported_" + name);
  expect(p.loader(true, true)).toBe(p.loader(false, true));
  expect(p.loader(true, true)).toContain("__cjs_unsupported_require_resolve");
});

it("does not suppress the effects of optional or indirect calls", () => {
  for (const use of [
    'require["resolve"]("./xhr-sync-worker.js")',
    'require.resolve?.("./xhr-sync-worker.js")',
    'require?.resolve("./xhr-sync-worker.js")',
    '(require.resolve)("./xhr-sync-worker.js")',
  ]) {
    const p = project("module.exports=" + use + ";");
    expect(p.loader()).toBe(p.loader(false));
    expect(p.loader()).not.toContain('"/lib/xhr-sync-worker.js"');
  }
});

it("does not fold a call of a resolver that other code may have changed", () => {
  const p = project('module.exports=(mutate(require),require.resolve("./xhr-sync-worker.js"));');
  expect(p.loader()).toContain('__cjs_unsupported_require_resolve("./xhr-sync-worker.js")');
});

it("uses the same virtual name in a lazy module even when a separate require loads its sibling", () => {
  const p = project('module.exports=()=>require("./sub/lazy");');
  p.add(
    "lib/sub/lazy.js",
    'const name = require.resolve("../xhr-sync-worker.js"); module.exports=[name, __filename, __dirname, require("../xhr-sync-worker.js")];',
  );
  const g = p.graph();
  const body = g.files["./lib/sub/lazy.js"]!;
  expect(body).toContain('"/lib/xhr-sync-worker.js"');
  expect(body).toContain('"/lib/sub/lazy.js"');
  expect(body).toContain('"/lib/sub"');
  expect(g.projectResolutions["./lib/sub/lazy.js"]?.["../xhr-sync-worker.js"]).toBe("./lib/xhr-sync-worker.js");
});

it("retains unresolved wrapper reads for files imported from beyond the root", () => {
  const p = project('module.exports=require("../../pkg-elsewhere/file");');
  p.add(
    "../pkg-elsewhere/file.js",
    'module.exports=[__filename,__dirname,require.resolve("../pkg/lib/xhr-sync-worker.js")];',
  );
  const body = p.graph().files["../pkg-elsewhere/file.js"]!;
  expect(body).toContain("__cjs_unsupported___filename");
  expect(body).toContain("__cjs_unsupported___dirname");
  expect(body).toContain("__cjs_unsupported_require_resolve");
  expect(body).not.toContain(p.root);
});

it("preserves automatic semicolon insertion before a filename read", () => {
  const p = project(
    "let observed = 0;\nfunction mark(){ observed++; }\nmark()\n__filename.toString()\nmodule.exports=observed;",
  );
  const text = p.loader();
  expect(text).toContain('mark()\n"/lib/api.cjs".toString()');
});

it("keeps the original guest root when a dependency outside the project forces new graph keys", async () => {
  const p = project(`const worker = require.resolve("./xhr-sync-worker.js");
    module.exports = () => __filename === "/lib/api.cjs" && __dirname === "/lib" &&
      worker === "/lib/xhr-sync-worker.js";`);
  const outside = p.add(
    "../lib/api.cjs",
    `module.exports = () => [__filename, __dirname, require.resolve("./leak.js")];`,
  );
  p.add("../lib/leak.js", 'throw new Error("never-evaluate-the-target");');
  const entry = p.add(
    "main.ts",
    `
    import probe from "./lib/api.cjs";
    import external from "../lib/api.cjs";
    export function run(): number {
      if (typeof external !== "function" || import.meta.filename !== "/main.ts") return -1;
      return probe() ? 1 : 0;
    }`,
  );
  const options = { target: "standalone", platform: "node", privateFs: true, allowJs: true, ir: true } as const;
  const { fileKeys, program, failures } = resolveProject(entry, options);
  expect(failures).toEqual([]);
  expect(fileKeys.get(p.file)).toBe("./pkg/lib/api.cjs");
  expect(fileKeys.get(outside)).toBe("./lib/api.cjs");
  expect(program.guestFiles?.["./pkg/lib/api.cjs"]).toBe("/lib/api.cjs");
  expect(program.guestFiles?.["./lib/api.cjs"]).toBeUndefined();
  expect(program.files["./lib/api.cjs"]).toContain("__cjs_unsupported_require_resolve");
  expect(program.files["./lib/api.cjs"]).toContain("__cjs_unsupported___filename");
  expect(program.files["./lib/api.cjs"]).toContain("__cjs_unsupported___dirname");
  expect(JSON.stringify(program.files)).not.toContain("never-evaluate-the-target");
  expect(JSON.stringify(program)).not.toContain(dirname(p.root));

  const result = await compileProject(entry, options);
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(Buffer.from(result.binary).includes(Buffer.from(dirname(p.root)))).toBe(false);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  expect((instance.exports.run as () => number)()).toBe(1);
}, 60_000);

it.each(["require.resolve = () => 'custom'", "delete require.resolve", "require['resolve'] = other"])(
  "does not fold a call through a modified resolver: %s",
  (effect) => {
    const p = project(effect + '; module.exports = require.resolve("./xhr-sync-worker.js");');
    expect(p.loader()).toBe(p.loader(false));
    expect(p.loader()).not.toContain('"/lib/xhr-sync-worker.js"');
  },
);
