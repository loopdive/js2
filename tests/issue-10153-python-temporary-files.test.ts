// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10153) A program in CPython's interpreter writes temporary files, which live in its memory. */
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { interpretedPython } from "../src/compiler/python-interpreter/program.js";
import { runPython } from "../src/runtime/python-run.js";

const read = (path: string) => new Uint8Array(readFileSync(new URL(`../${path}`, import.meta.url)));
const interpreter = {
  module: read("third_party/cpython/interpreter.wasm"),
  library: JSON.parse(brotliDecompressSync(read("third_party/cpython/interpreter-library.json.br")).toString()),
};

/** The lines that the program prints. */
async function linesOf(program: string): Promise<string[]> {
  const main = { name: "main.py", text: program };
  const { binary } = await interpretedPython({ main, beside: new Map(), installed: new Map() }, interpreter);
  const { output, error } = await runPython(binary);
  expect(error).toBeUndefined();
  return output.trimEnd().split("\n");
}

const START = `import os, pathlib, shutil, sys, tempfile, time
p = pathlib.Path(tempfile.mkdtemp())
def attempt(call, *args):
    try: print(call(*args))
    except OSError as error: print(type(error).__name__)
`;

// What each program prints is what it prints in regular Python.
describe("#10153 temporary files", { timeout: 60_000 }, () => {
  it("#10330 distinguishes absent bytecode from read-only packaged files", async () => {
    const program = `${START}
import errno, importlib.util
for directory in sys.path:
    source = os.path.join(directory, "not_loaded.py")
    for path in (source + "c", importlib.util.cache_from_source(source)):
        pathlib.Path(path).unlink(missing_ok=True)
print("clean")
missing = "/program/absent"
attempt(os.remove, missing)
attempt(os.rmdir, missing)
attempt(os.rename, missing, p / "moved")
attempt(os.utime, missing)
for call, args in [(os.remove, (__file__,)), (os.rmdir, ("/program",)),
                   (os.rename, (__file__, p / "main.py")), (os.utime, (__file__,))]:
    try: call(*args)
    except OSError as error: print(error.errno == errno.EROFS)
print(os.path.isfile(__file__))
f = p / "temp"
f.touch()
f.unlink()
attempt(os.remove, f)
`;
    expect(await linesOf(program)).toEqual([
      "clean",
      ...Array(4).fill("FileNotFoundError"),
      ...Array(5).fill("True"),
      "FileNotFoundError",
    ]);
  });

  it("#10330 timestamps bytecode written by the program so it can be archived", async () => {
    const program = `${START}
import py_compile, zipfile
script = p / "__main__.py"
script.write_text("answer = 42\\n")
compiled = pathlib.Path(py_compile.compile(str(script), doraise=True))
print(abs(compiled.stat().st_mtime - time.time()) < 60)
with zipfile.ZipFile(p / "app.zip", "w") as archive:
    archive.write(compiled, "__main__.pyc")
    archive.write("/program", "source")
    archive.write(__file__, "source/main.py")
with zipfile.ZipFile(p / "app.zip") as archive:
    print(archive.read("__main__.pyc") == compiled.read_bytes())
    print(archive.getinfo("source/").date_time == archive.getinfo("source/main.py").date_time)
print(compiled.parent == p / "__pycache__")
shutil.rmtree(p)
print(compiled.exists())
`;
    expect(await linesOf(program)).toEqual(["True", "True", "True", "True", "False"]);
  });

  it("#10330 refuses to create entries under a regular file during extraction", async () => {
    const program = `${START}
import zipfile
target = p / "entry"
target.write_text("original")
with zipfile.ZipFile(p / "app.zip", "w") as archive:
    archive.writestr("entry/child", "new")
with zipfile.ZipFile(p / "app.zip") as archive:
    attempt(archive.extractall, p)
attempt(os.mkdir, target / "child")
attempt(os.rename, p / "app.zip", target / "child")
print(target.read_text(), (p / "app.zip").is_file())
`;
    expect(await linesOf(program)).toEqual([...Array(3).fill("NotADirectoryError"), "original True"]);
  });

  it("writes, appends, overwrites and cuts", async () => {
    const program = `${START}
f = p / "a.txt"
f.write_text("ünö\\ntwo\\n")
with open(f, "a") as file: file.write("three\\n")
with open(f, "r+b") as file:
    file.seek(6); file.write(b"TWO"); file.seek(20); file.write(b"end"); file.seek(0); print(file.read())
    file.truncate(5); print(file.tell(), os.fstat(file.fileno()).st_size)
print(f.read_text(), abs(f.stat().st_mtime - time.time()) < 60)
with open(p / "gone", "w+") as file:
    file.write("still there"); os.remove(p / "gone"); file.seek(0); print(file.read(), (p / "gone").exists())
`;
    expect(await linesOf(program)).toEqual([
      "b'\\xc3\\xbcn\\xc3\\xb6\\nTWO\\nthree\\n\\x00\\x00\\x00\\x00end'",
      "23 5",
      "ünö True",
      "still there False",
    ]);
  });

  it("makes, lists, renames and removes folders", async () => {
    const program = `${START}
(p / "deep/er").mkdir(parents=True); (p / "deep-er").mkdir(); (p / "deep.txt").write_text("beside")
for i in range(300): (p / "deep/er" / f"{i:03}").write_text(str(i))
for entry in os.scandir(p / "deep/er"):
    if entry.name > "002": os.remove(entry)
os.rename(p / "deep", p / "moved")
print(sorted(f.relative_to(p).as_posix() for f in p.rglob("*")))
shutil.make_archive(str(p / "z"), "zip", p / "moved"); shutil.unpack_archive(p / "z.zip", p / "out")
print((p / "out/er/002").read_text())
shutil.rmtree(p); print(p.exists())
`;
    expect(await linesOf(program)).toEqual([
      "['deep-er', 'deep.txt', 'moved', 'moved/er', 'moved/er/000', 'moved/er/001', 'moved/er/002']",
      "2",
      "False",
    ]);
  });

  it("refuses what a file system refuses, and to write elsewhere", async () => {
    const program = `${START}
(p / "folder/in").mkdir(parents=True); (p / "file").write_text("")
attempt(open, p / "none"); attempt(open, p / "file", "x"); attempt(open, p / "no/file", "w"); attempt(open, p)
attempt(os.rmdir, p / "folder"); attempt(os.mkdir, p / "folder"); attempt(os.listdir, p / "file")
attempt(os.rename, p / "folder", p / "file"); attempt(os.rename, p / "folder", p / "folder/in/side")
for path in ("/elsewhere", "/program/main.py", "/program/new", "/tmpfile"): attempt(open, path, "w")
`;
    expect(await linesOf(program)).toEqual([
      ...["FileNotFoundError", "FileExistsError", "FileNotFoundError", "IsADirectoryError"],
      ...["OSError", "FileExistsError", "NotADirectoryError", "NotADirectoryError", "OSError"],
      ...["OSError", "OSError", "OSError", "OSError"],
    ]);
  });

  it("gives an open file a second number", async () => {
    const program = `${START}
with tempfile.TemporaryFile() as file:
    print("before", flush=True)
    saved = os.dup(1); os.dup2(file.fileno(), 1); os.write(1, b"captured"); os.dup2(saved, 1); os.close(saved)
    print(os.lseek(file.fileno(), 0, os.SEEK_CUR), os.lseek(file.fileno(), 0, 0), file.read())
attempt(os.dup, 200)
`;
    expect(await linesOf(program)).toEqual(["before", "8 0 b'captured'", "OSError"]);
  });
});
