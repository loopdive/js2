// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10396. Node's cp-sync.js delegates unfiltered directories to the binding.
// Check that fast path on private files, then use the public APIs over WASI.
import { constants, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY, WASI_LIBRARY } from "../src/node-library/shipped-library.js";
import { nodeBindings, UVException } from "./helpers/node-bindings.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const { O_RDONLY, O_CREAT, O_WRONLY, O_TRUNC, COPYFILE_EXCL } = constants;
function setup() {
  const { internalBinding } = nodeBindings();
  const fs = internalBinding("fs");
  const files = internalBinding("fs/files");
  const read = (file: string) => fs.readFileUtf8(file, O_RDONLY);
  const write = (file: string, text: string) => fs.writeFileUtf8(file, text, O_WRONLY | O_CREAT | O_TRUNC, 0o644);
  function copy(src: string, dest: string, force = true) {
    fs.cpSyncCheckPaths(src, dest, false, true);
    fs.cpSyncCopyDir(src, dest, force, false, false, false, true);
  }
  fs.mkdir("/src/empty", 0o755, true);
  write("/src/data", "before");
  return { fs, files, read, write, copy };
}

describe("#10396 Node directory copies", () => {
  it.each([SHIPPED_LIBRARY, WASI_LIBRARY])("loads the two copy algorithms only with their callers", (library) => {
    const graph = (id: string, member: string) => {
      const { files, bindings } = shippedFiles(library, new Map([[id, new Set([member])]]), (name) => name === member);
      return [...files.map((file) => file.id), ...bindings.map((binding) => binding.name)];
    };
    const promises = graph("fs/promises", "cp");
    expect(promises).toContain("internal/fs/cp/cp");
    expect(promises).not.toContain("fs/copy");
    expect(graph("fs", "cpSync")).toContain("fs/copy");
    expect(graph("fs", "readFileSync")).not.toContain("fs/copy");
    expect(graph("fs", "copyFileSync")).toContain("fs/copy-file");
  });

  it("restores file and directory modes and timestamps, including for overwritten files", () => {
    const { copy, files, fs, read, write } = setup();
    fs.chmod("/src/empty", 0o511);
    fs.chmod("/src/data", 0o451);
    fs.utimes("/src/data", 1500000000, 1600000000);
    copy("/src", "/dst/child");
    const target = "/dst/child/data";
    expect(files.stat("/dst/child/empty").mode & 0o777).toBe(0o511);
    expect(files.stat(target).mode & 0o777).toBe(0o451);
    expect(files.stat(target).modified).toEqual([1600000000, 0]);
    // Node's CopyUtimes passes seconds as a double to libuv.
    const accessed = (path: string) => {
      const [whole, nanos] = files.stat(path).accessed;
      return whole + nanos / 1e9;
    };
    expect(accessed(target)).toBe(accessed("/src/data"));
    fs.chmod(target, 0o600);
    write(target, "several bytes longer");
    copy("/src", "/dst/child", false);
    expect(read(target)).toBe("several bytes longer");
    copy("/src", "/dst/child");
    expect(read(target)).toBe("before");
    expect(files.stat(target).mode & 0o777).toBe(0o451);
    expect(files.stat(target).modified).toEqual([1600000000, 0]);
  });

  it("checks aliased parents before creating missing directories and rejects link loops", () => {
    const { fs, copy, read } = setup();
    fs.symlink("src/empty", "/alias");
    for (const dest of ["/src", "/alias/missing/copy", "/src/empty/../child"]) {
      expect(() => copy("/src", dest)).toThrow(expect.objectContaining({ code: "ERR_FS_CP_EINVAL" }));
    }
    expect(fs.readdir("/src/empty", "utf8", false)).toEqual([]);
    expect(fs.readdir("/src", "utf8", false)).toEqual(["data", "empty"]);
    fs.symlink("loop", "/src/loop");
    expect(() => copy("/src", "/out")).toThrow(expect.objectContaining({ code: "ELOOP" }));
    expect(read("/src/data")).toBe("before");
  });

  it("guards inodes before truncation even for existing entries in another tree", () => {
    const { fs, copy, read } = setup();
    fs.mkdir("/dst", 0o755, false);
    fs.link("/src/data", "/dst/data");
    fs.symlink("src/data", "/pointer");
    for (const dest of ["/src/data", "/dst/data", "/pointer"]) {
      fs.copyFile("/src/data", dest, 0);
      expect(() => fs.copyFile("/src/data", dest, COPYFILE_EXCL)).toThrow(UVException);
      expect(() => fs.cpSyncCheckPaths("/src/data", dest, false, false)).toThrow(
        expect.objectContaining({ code: "ERR_FS_CP_EINVAL" }),
      );
    }
    expect(() => copy("/src", "/dst")).toThrow(expect.objectContaining({ code: "ERR_FS_CP_EINVAL" }));
    expect(read("/src/data")).toBe("before");
  });

  it("replaces a link itself on override, leaving its former target alone", () => {
    const { fs, write, read, files } = setup();
    write("/target", "unrelated");
    fs.symlink("target", "/pointer");
    fs.cpSyncOverrideFile("/src/data", "/pointer", 0, true);
    expect(read("/pointer")).toBe("before");
    expect(read("/target")).toBe("unrelated");
    expect(files.stat("/pointer", false).mode & constants.S_IFMT).toBe(constants.S_IFREG);
  });

  it("preserves the source if a filtered traversal reaches it through a destination directory link", () => {
    const { fs, read, write } = setup();
    fs.mkdir("/dst", 0o755, false);
    fs.symlink("../src/empty", "/dst/empty");
    write("/src/empty/file", "original");
    fs.cpSyncCheckPaths("/src", "/dst", false, true);
    expect(() => fs.cpSyncOverrideFile("/src/empty/file", "/dst/empty/file", 0, false)).toThrow(
      expect.objectContaining({ code: "ERR_FS_CP_EINVAL" }),
    );
    expect(read("/src/empty/file")).toBe("original");
  });

  it.each(["read", "write"])("closes both open descriptors if %s fails", (method) => {
    const { fs, files, read } = setup();
    const opened = vi.spyOn(files, "open");
    vi.spyOn(files, method).mockImplementationOnce(() => {
      throw new Error("failed transfer");
    });
    expect(() => fs.copyFile("/src/data", "/partial", 0)).toThrow("failed transfer");
    expect(opened.mock.results).toHaveLength(2);
    for (const { value } of opened.mock.results)
      expect(() => files.statOf(value)).toThrow(expect.objectContaining({ code: "EBADF" }));
    expect(read("/src/data")).toBe("before");
  });
});

const PROGRAM = `import {
  cp,
  cpSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  statSync,
  lstatSync,
  unlinkSync,
  linkSync,
  existsSync,
  utimesSync,
  readdirSync,
} from "node:fs";
import { cp as copy } from "node:fs/promises";
import { pathToFileURL } from "node:url";
function error(run) {
  try {
    run();
    console.log("unexpected success");
  } catch (e) {
    console.log(e.code);
  }
}
async function run() {
  mkdirSync("src/sub/empty", { recursive: true });
  writeFileSync("src/π.txt", "hello");
  writeFileSync("src/sub/note", "αβγ");
  const bytes = new Uint8Array(2 * 65536 + 9);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  writeFileSync("src/sub/binary", bytes);
  utimesSync("src/sub/note", 111222333, 1600000000);
  cpSync("src", "some/place/copy", { recursive: true, preserveTimestamps: true });
  const data = readFileSync("some/place/copy/sub/binary");
  console.log(data.length, data[65536], data[131080], statSync("some/place/copy/sub/empty").isDirectory());
  console.log(readFileSync("some/place/copy/π.txt", "utf8"), statSync("some/place/copy/sub/note").mtimeMs);
  writeFileSync("some/place/copy/sub/note", "overwritten only with force");
  cpSync("src", "some/place/copy", { recursive: true, force: false });
  console.log(readFileSync("some/place/copy/sub/note", "utf8"));
  cpSync("src", "some/place/copy", { recursive: true });
  console.log(readFileSync("some/place/copy/sub/note", "utf8"));
  cpSync(pathToFileURL("src/π.txt"), "new/one");
  cpSync("src/sub/note", "new/one", { preserveTimestamps: true });
  console.log(readFileSync("new/one", "utf8"), statSync("new/one").mtimeMs);
  const seen = [];
  cpSync("src", "filtered", {
    recursive: true,
    filter: (from, to) => {
      seen.push(from + "->" + to);
      return !from.endsWith("sub");
    },
  });
  console.log(seen.sort().join("|"), readdirSync("filtered").join());
  error(() => cpSync("src", "without-recursion"));
  error(() => cpSync("src", "src/sub/missing/tree", { recursive: true }));
  error(() => cpSync("src/π.txt", "src/π.txt"));
  error(() => cpSync("src", "new/one", { recursive: true }));
  error(() => cpSync("new/one", "src"));
  error(() => cpSync("new/one", "src/π.txt", { force: false, errorOnExist: true }));
  error(() => cpSync("src", "filtered", { recursive: true, force: false, errorOnExist: true }));
  error(() => cpSync("src", "invalid", { recursive: true, filter: async () => true }));
  error(() => cpSync("absent", "never/created"));
  console.log(existsSync("src/sub/missing"), existsSync("never"), existsSync("invalid"));
  linkSync("new/one", "hard");
  error(() => cpSync("new/one", "hard"));
  console.log(readFileSync("hard", "utf8"));
  mkdirSync("links");
  symlinkSync("../src/π.txt", "links/pointer");
  symlinkSync("absent", "links/missing");
  cpSync("links", "raw", { recursive: true, verbatimSymlinks: true });
  console.log(readlinkSync("raw/pointer"), readlinkSync("raw/missing"));
  cpSync("links", "resolved", { recursive: true });
  console.log(
    readlinkSync("resolved/pointer").endsWith("/src/π.txt"),
    readlinkSync("resolved/missing").endsWith("/links/absent"),
  );
  console.log(
    readlinkSync("resolved/pointer").startsWith("/"),
    readFileSync("resolved/pointer", "utf8"),
    existsSync("resolved/missing"),
  );
  unlinkSync("resolved/missing");
  symlinkSync("../links/absent", "resolved/missing");
  console.log(readlinkSync("resolved/missing"));
  mkdirSync("nested/place", { recursive: true });
  symlinkSync("nested/place", "alias");
  cpSync("links/pointer", "alias/item");
  console.log(readFileSync("alias/item", "utf8"), readlinkSync("nested/place/item").endsWith("/src/π.txt"));
  cpSync("links/pointer", "ordinary", { dereference: true, recursive: true });
  console.log(lstatSync("ordinary").isFile(), readFileSync("ordinary", "utf8"));
  symlinkSync("src", "dirlink");
  cpSync("new/one", "dirlink");
  console.log(lstatSync("dirlink").isFile(), readFileSync("src/π.txt", "utf8"));
  await copy("src", "promises", { recursive: true, filter: async (name) => !name.endsWith("sub") });
  console.log("promise", readdirSync("promises").join());
  await new Promise((resolve, reject) => cp("src/sub/note", "cb/test", (e) => (e ? reject(e) : resolve())));
  console.log("callback", readFileSync("cb/test", "utf8"));
}
run().catch((e) => console.log("unexpected", e.name, e.code, e.message));
`;

it("#10396 cpSync, cp and fs/promises.cp match Node over WASI", { timeout: 1_200_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(node.code, node.errors).toBe(0);
  expect(node.lines).toEqual([
    "131081 25 58 true",
    "hello 1600000000000",
    "overwritten only with force",
    "αβγ",
    "αβγ 1600000000000",
    "src->filtered|src/sub->filtered/sub|src/π.txt->filtered/π.txt π.txt",
    "ERR_FS_EISDIR",
    "ERR_FS_CP_EINVAL",
    "ERR_FS_CP_EINVAL",
    "ERR_FS_CP_DIR_TO_NON_DIR",
    "ERR_FS_CP_NON_DIR_TO_DIR",
    "ERR_FS_CP_EEXIST",
    "ERR_FS_CP_EEXIST",
    "ERR_INVALID_RETURN_VALUE",
    "ENOENT",
    "false false false",
    "ERR_FS_CP_EINVAL",
    "αβγ",
    "../src/π.txt absent",
    "true true",
    "true hello false",
    "../links/absent",
    "hello true",
    "true hello",
    "true hello",
    "promise π.txt",
    "callback αβγ",
    "",
  ]);
  expect(wasi.lines, wasi.errors).toEqual(node.lines);
  expect(readFileSync(join(wasi.root, "some/place/copy/sub/binary"))).toEqual(
    readFileSync(join(node.root, "src/sub/binary")),
  );
  // The host can resolve the stored link inside its grant, even when the
  // guest sees an absolute path. Verbatim links retain their spelling.
  expect(readlinkSync(join(wasi.root, "resolved/pointer"))).toBe("../src/π.txt");
  expect(readlinkSync(join(wasi.root, "nested/place/item"))).toBe("../../src/π.txt");
  expect(readlinkSync(join(wasi.root, "raw/missing"))).toBe("absent");
  expect(readFileSync(join(wasi.root, "resolved/pointer"), "utf8")).toBe("hello");
});
