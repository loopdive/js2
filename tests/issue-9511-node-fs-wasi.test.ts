// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9511 — Node's own `fs` in a WASI command, on the files of its host.

import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { outlineOf } from "../src/node-library/outline.js";
import { SHIPPED_LIBRARY, WASI_LIBRARY } from "../src/node-library/shipped-library.js";

const run = promisify(execFile);

describe("#9511 what a program holds of Node's library", () => {
  const cut = (id: string, member: string, mentioned = "") => {
    const { files } = shippedFiles(SHIPPED_LIBRARY, new Map([[id, new Set([member])]]), (name) => name === mentioned);
    return new Map(files.map((file) => [file.id, file]));
  };
  const exported = (id: string, member: string) => {
    const file = cut(id, member).get(id)!;
    return [...outlineOf(id, file.text).exports.keys()];
  };

  it("cuts a file whose exports have a name of their own", () => {
    // `module.exports = fs = { … }`
    expect(exported("fs", "readFileSync")).toContain("readFileSync");
    expect(exported("fs", "readFileSync")).not.toContain("writeFileSync");
    // `join` asks for `normalize`: `const posix = { … }; module.exports = posix;`
    expect(exported("path", "join")).toEqual(["normalize", "join"]);
  });

  it("has `win32` where the program takes it", () => {
    expect(cut("path", "win32").get("path")!.text).toContain("isWindowsReservedName");
    expect(cut("path", "join").get("path")!.text).not.toContain("isWindowsReservedName");
  });

  it("has Node's parser of URLs behind a path only in a program with the word", () => {
    expect(cut("fs", "readFileSync").get("internal/url")!.standIn).toBe(true);
    expect(cut("fs", "readFileSync", "URL").get("internal/url")!.standIn).toBe(false);
  });

  it.each([SHIPPED_LIBRARY, WASI_LIBRARY])("has every operation that the bindings ask for", (library) => {
    const asked = ["bindings/fs", "bindings/fs/watching"].flatMap((name) =>
      [...library.runtime(name)!.matchAll(/\bfiles\.(\w+)\b(?!`)/g)].map(([, operation]) => operation!),
    );
    expect(asked).toContain("readlink");
    const files = ["files", "descriptors"].map((name) => library.runtime(`bindings/fs/${name}`) ?? "").join("");
    expect([...new Set(asked)].filter((name) => !new RegExp(`^ {2,4}${name}\\b`, "m").test(files))).toEqual([]);
  });
});

const PROGRAM = `import { Buffer } from "node:buffer";
import * as fs from "node:fs";
const show = (what) => {
  try { console.log(JSON.stringify(what())); }
  catch (e) { console.log(e.name, e.code, e.message, e.syscall, e.path, e.dest); }
};
show(() => fs.mkdirSync("a"));
show(() => fs.mkdirSync("a"));
show(() => fs.mkdirSync("a/b/c", { recursive: true }));
show(() => fs.writeFileSync("a/x.txt", "hällo"));
show(() => fs.appendFileSync("a/x.txt", "!!"));
show(() => fs.readFileSync("a/x.txt", "utf8"));
show(() => fs.readFileSync("a/x.txt").toString("hex"));
show(() => fs.readFileSync("a/none", "utf8"));
show(() => fs.readFileSync("a"));
show(() => {
  const s = fs.statSync("a/x.txt");
  return [s.size, s.isFile(), s.isDirectory(), Math.abs(s.mtimeMs - Date.now()) < 60000, s.nlink];
});
show(() => fs.statSync("nope", { throwIfNoEntry: false }) === undefined);
show(() => fs.readdirSync("a", { withFileTypes: true }).map((d) => [d.name, d.isDirectory(), d.isFile()]).sort());
show(() => fs.readdirSync("a", { recursive: true }).sort());
show(() => fs.readdirSync("nope"));
show(() => fs.renameSync("a/x.txt", "a/y.txt"));
show(() => fs.renameSync("a/x.txt", "a/z.txt"));
show(() => fs.copyFileSync("a/y.txt", "a/z.txt"));
show(() => fs.copyFileSync("a/y.txt", "a/z.txt", fs.constants.COPYFILE_EXCL));
show(() => fs.symlinkSync("y.txt", "a/l"));
show(() => [fs.readlinkSync("a/l"), fs.lstatSync("a/l").isSymbolicLink(), fs.realpathSync("a/l").endsWith("/a/y.txt")]);
show(() => fs.linkSync("a/y.txt", "a/h"));
show(() => [fs.statSync("a/h").nlink, fs.truncateSync("a/h", 3), fs.readFileSync("a/y.txt").length]);
show(() => {
  const f = fs.openSync("a/rw", "w+");
  fs.writeSync(f, "0123456789");
  const some = Buffer.alloc(4);
  const n = fs.readSync(f, some, 0, 4, 3);
  fs.writeSync(f, "XY", 1);
  const all = Buffer.alloc(20);
  const m = fs.readSync(f, all, 0, 20, 0);
  fs.fsyncSync(f);
  fs.ftruncateSync(f, 5);
  const { size } = fs.fstatSync(f);
  fs.closeSync(f);
  return [n, some.toString(), m, all.toString("utf8", 0, m), size];
});
show(() => fs.closeSync(77));
show(() => {
  // The host keeps whole seconds.
  fs.utimesSync("a/rw", 1000, 2000);
  const s = fs.statSync("a/rw");
  return [s.atimeMs, s.mtimeMs];
});
show(() => fs.accessSync("a/nn"));
show(() => fs.unlinkSync("a/nn"));
show(() => fs.rmdirSync("a"));
show(() => fs.rmSync("a"));
show(() => { fs.unlinkSync("a/rw"); return fs.existsSync("a/rw"); });
show(() => {
  const big = Buffer.alloc(300001, 7);
  fs.writeFileSync("big", big);
  return fs.readFileSync("big").equals(big);
});
show(() => {
  fs.mkdirSync("many");
  for (let i = 0; i < 300; i++) fs.writeFileSync(\`many/a-rather-long-name-of-a-file-\${i}\`, "");
  return fs.readdirSync("many").length;
});
// A directory behind a link, and what is no name.
show(() => { fs.mkdirSync("d/e", { recursive: true }); fs.symlinkSync("d/e", "ln"); fs.writeFileSync("d/x", "in d"); });
show(() => fs.readFileSync("ln/../x", "utf8"));
show(() => fs.readFileSync("missing/../d/x", "utf8"));
show(() => fs.readFileSync("d/x/../x", "utf8"));
show(() => fs.realpathSync.native("ln/").endsWith("/d/e"));
show(() => fs.rmdirSync("d/e/."));
show(() => fs.lstatSync("ln/.").isSymbolicLink());
show(() => fs.mkdirSync("n1/n2/n3", { recursive: true }));
// More than the memory for the host holds.
try { fs.symlinkSync("t".repeat(70000), "b"); } catch (e) { console.log(e.code); }
show(() => {
  const f = fs.openSync("d/x", "r");
  const directory = fs.openSync("d", "r");
  fs.fsyncSync(f);
  fs.fsyncSync(directory);
  fs.closeSync(directory);
  try { fs.writeSync(f, "x"); } catch (e) { console.log(e.message); }
  try { fs.ftruncateSync(f, 1); } catch (e) { console.log(e.message); }
  fs.closeSync(f);
});
show(() => { const f = fs.openSync("w", "w"); try { return fs.readSync(f, Buffer.alloc(1)); } finally { fs.closeSync(f); } });
show(() => fs.closeSync(null));
fs.readFile("a/y.txt", "utf8", (error, text) => {
  console.log(error, text);
  fs.readFile("a/none", (error) => console.log(error.message));
});
console.log("before the callbacks");
`;

it("#9511 `fs` does on WASI what it does in Node", { timeout: 1_200_000 }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "js2-node-fs-"));
  const file = join(folder, "program.mjs");
  writeFileSync(file, PROGRAM);
  const root = (name: string) => mkdtempSync(join(folder, `${name}-`));
  const [ours, nodes] = [root("wasi"), root("node")];
  const script = fileURLToPath(new URL("helpers/run-on-wasi.ts", import.meta.url));
  const flags = ["--no-warnings", "--stack-size=8000", "--max-old-space-size=4500", "--import", "tsx"];
  const env = { ...process.env, JS2WASM_VALIDATE_PREPARED: "0" };
  const [wasi, node] = await Promise.all([
    run(process.execPath, [...flags, script, file, ours], { env }),
    run(process.execPath, [file], { cwd: nodes }),
  ]);
  expect(wasi.stdout.split("\n")).toEqual(node.stdout.split("\n"));
  const list = (directory: string) => readdirSync(directory, { recursive: true }).sort();
  expect(list(ours)).toEqual(list(nodes));
  expect(readFileSync(join(ours, "a/z.txt"), "utf8")).toBe("hällo!!");
});
