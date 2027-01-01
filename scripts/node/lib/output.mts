// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The standalone test runner reuses the WASI stream factories, with a byte sink in place of fd_write. */
import { own } from "../../../src/node/library/library-text.ts";
import type { NodeLibrary } from "./lib-source.mts";

export const OUTPUT_MODULE = "internal/fs/sync_write_stream";
const OUTPUT = "wasi/process/output";
const STREAMS = "wasi/process/streams";
const PREFIX = "\0js2:fd:";

export function runnerParts(builtins: readonly string[]) {
  const parts = ["entry", "globals", "commonjs", "printed"];
  if (builtins.includes(OUTPUT_MODULE)) parts.push(OUTPUT, STREAMS);
  return parts;
}

/** The transport holds lines of text. Do not decode possibly split characters or let stream data impersonate a verdict. */
export function outputSetup(library: NodeLibrary, builtins: readonly string[]) {
  const streams = builtins.includes(OUTPUT_MODULE);
  if (!streams && !builtins.includes("fs")) return "";
  const install = streams
    ? `if (streams) ${own(library, STREAMS)}(requireBuiltin, ${own(library, OUTPUT)}(requireBuiltin));`
    : "";
  return `requireBuiltin.library.writeOutput = (fd, bytes) => {
    const data = requireBuiltin("buffer").Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    print(${JSON.stringify(PREFIX)} + fd + ":" + data.toString("base64"));
  };
  ${install}`;
}

export type OutputSink = (fd: 1 | 2, bytes: Buffer) => void;

/** Return undefined for console lines, including the runner's end marker. */
export function outputOf(line: string) {
  if (!line.startsWith(PREFIX)) return;
  const fd = line[PREFIX.length];
  const data = line.slice(PREFIX.length + 2);
  const bytes = Buffer.from(data, "base64");
  if ((fd !== "1" && fd !== "2") || line[PREFIX.length + 1] !== ":" || bytes.toString("base64") !== data)
    throw Error("malformed Node output record");
  return { fd: fd === "1" ? (1 as const) : (2 as const), bytes };
}
