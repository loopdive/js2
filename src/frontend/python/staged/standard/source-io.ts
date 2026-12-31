// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Source files already provided to the compiler form a read-only filesystem.
 * An unknown path or a write must stop evaluation before accessing the host. */
import { refuse } from "../../diagnostics.js";
import type { Evaluator } from "../evaluator.js";
import { NONE, ListObject, int, tuple, str, type Builtin } from "../values.js";

/** A virtual namespace of supplied files. It contains no host paths or symlinks. */
export const sourceInfo = (sources: ReadonlyMap<string, string>): Builtin => ({
  kind: "builtin",
  name: "source_info",
  call: ({ values: [path] }, at) => {
    if (path?.kind !== "str") return refuse("stat requires a known path", at);
    const key = path.value.replace(/^\//, "");
    const file = sources.get(path.value) ?? sources.get(key);
    if (file !== undefined) return tuple([int(0o100444), int(new TextEncoder().encode(file).length)]);
    if (
      !key ||
      key === "." ||
      [...sources.keys()].some((n) => n.startsWith(key + "/") || n.startsWith("/" + key + "/"))
    )
      return tuple([int(0o40555), int(0)]);
    return NONE;
  },
});

/** Enumerate the immediate children of a supplied source directory, without host IO. */
export const sourceChildren = (sources: ReadonlyMap<string, string>): Builtin => ({
  kind: "builtin",
  name: "source_children",
  call: ({ values: [path] }, at) => {
    if (path?.kind !== "str") return refuse("listdir requires a known path", at);
    const prefix = path.value ? path.value + "/" : "";
    const names = new Set<string>();
    for (const source of sources.keys()) {
      const name = source.replace(/^\//, "");
      if (name.startsWith(prefix)) {
        const child = name.slice(prefix.length).split("/", 1)[0];
        if (child && child !== "." && child !== "..") names.add(child);
      }
    }
    return new ListObject([...names].map(str));
  },
});

export const openSource = (run: Evaluator): Builtin => ({
  kind: "builtin",
  name: "open",
  call: ({ values, keywords }, at) => run.callMethod(run.importModule("_pyio", at), "open", values, at, keywords),
});

export const readSource = (sources: ReadonlyMap<string, string>): Builtin => ({
  kind: "builtin",
  name: "_read_source",
  call: ({ values: [file, mode] }, at) => {
    if (file?.kind !== "str" || mode?.kind !== "str" || !["r", "rt", "tr", "rb", "br"].includes(mode.value))
      return refuse("open() requires a supplied source file and a read-only mode", at);
    const source = sources.get(file.value) ?? sources.get("/" + file.value);
    return source === undefined ? refuse("open() can only read supplied source files", at) : str(source);
  },
});

export const SOURCE_IO = `
class _SourceReader(BytesIO):
    mode = "rb"

    def writable(self):
        self._checkClosed()
        return False

    def write(self, data, /):
        raise UnsupportedOperation("write")

    def truncate(self, pos=None, /):
        raise UnsupportedOperation("truncate")

    def getbuffer(self):
        return super().getbuffer().toreadonly()

def open(file, mode="r", buffering=-1, encoding=None, errors=None, newline=None, closefd=True, opener=None):
    text = _read_source(file, mode)
    if opener is not None or buffering != -1:
        raise UnsupportedOperation("custom openers and buffering require runtime I/O")
    if not closefd:
        raise ValueError("Cannot use closefd=False with file name")
    binary = "b" in mode
    if binary and encoding is not None:
        raise ValueError("binary mode doesn't take an encoding argument")
    if binary and errors is not None:
        raise ValueError("binary mode doesn't take an errors argument")
    if binary and newline is not None:
        raise ValueError("binary mode doesn't take a newline argument")
    buffer = _SourceReader(text.encode("utf-8"))
    buffer.name = file
    if binary:
        return buffer
    stream = TextIOWrapper(buffer, encoding, errors, newline)
    stream.mode = mode
    return stream
`;
