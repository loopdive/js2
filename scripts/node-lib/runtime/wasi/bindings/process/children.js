// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Processes that a WASI command starts: its host starts the command itself anew, where it may (`src/run/command-port.ts`),
 * and nothing else. A question goes to a descriptor of its own, and so does the answer.
 */
const { library } = requireBuiltin;
const { HostStream } = library.internalBinding("net/host-stream");
const { denySpawn } = library.internalBinding("process/denial");
const { UV_ENOENT, UV_ENOTSUP, UV_EOF } = library.internalBinding("uv");
const { readBytes, writeBytes, encode, decode, BYTES_SIZE } = library.internalBinding("wasi");

/** What the host answers. */
function ask(question) {
  const request = encode(JSON.stringify(question));
  if (request.length > BYTES_SIZE) throw new RangeError("child process request too large");
  writeBytes(library.spawnDescriptor, request);
  return JSON.parse(decode(readBytes(library.spawnDescriptor, BYTES_SIZE)));
}
/** What the host reads next of an answer. */
function bytesOfAnswer(length) {
  const bytes = requireBuiltin("buffer").Buffer.alloc(length);
  for (let at = 0; at < length; ) {
    const part = readBytes(library.spawnDescriptor, length - at);
    if (part.length === 0) throw new Error("incomplete child process output");
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** Whether the command can be started so. Throws where it may start nothing. */
function canStart({ file, cwd, detached, uid, gid }) {
  if (library.spawnDescriptor === undefined) denySpawn(file);
  return (cwd == null || cwd === library.process.cwd()) && !detached && uid == null && gid == null;
}
/** A stream of a child as the host knows it, undefined for one that it cannot have. */
function kindOf({ type, fd, handle, wrapType }) {
  if (type === "pipe" || type === "overlapped") return "pipe";
  if (type === "ignore") return "ignore";
  const descriptor = type === "wrap" ? handle.fd : fd;
  return wrapType !== "tcp" && descriptor >= 0 && descriptor <= 2 ? descriptor : undefined;
}

/** Hears from the host how the process ended: one text, and its end. */
class Ending {
  hasRoom = true;
  #text = "";
  #ended;
  constructor(descriptor, ended) {
    this.#ended = ended;
    new HostStream(descriptor, this);
  }
  join(stream) {
    this.stream = stream;
  }
  flush() {}
  receive(bytes) {
    this.#text += decode(bytes);
  }
  finish() {
    this.stream.fail();
    const { status, signal } = JSON.parse(this.#text);
    this.#ended(status, signal);
  }
}

/** The number and the first descriptor of a new process, or the number of an error. */
function askToStart(options, streams) {
  const { file, args, envPairs } = options;
  const isPossible = canStart(options);
  if (file !== library.process.execPath) return UV_ENOENT;
  if (!isPossible || streams.includes(undefined)) return UV_ENOTSUP;
  const { pid, error, first, denied } = ask({ file, args: args.map(String), envPairs, streams });
  if (denied) denySpawn(file);
  return error || { pid, first };
}

module.exports = {
  startChild(options, ended) {
    const streams = options.stdio.map(kindOf);
    const pipes = options.stdio.flatMap(({ handle }, index) => (streams[index] === "pipe" ? [{ handle, index }] : []));
    const started = askToStart(options, streams);
    if (typeof started === "number") {
      // As in Node the program can read from them all the same, and finds their end.
      for (const { handle } of pipes) handle.finish(UV_EOF);
      return started;
    }
    const { pid, first } = started;
    for (const { handle, index } of pipes) handle.open(first + index);
    new Ending(first + streams.length, ended);
    return { pid, kill: (signal) => ask({ kill: pid, signal }).error };
  },
  runChild(options) {
    const { file, args, envPairs, maxBuffer, timeout, stdio } = options;
    const hasPipes = stdio.length === 3 && stdio.every(({ type, input }) => type === "pipe" && input == null);
    if (!canStart(options) || !hasPipes) denySpawn(file);
    if (file !== library.process.execPath)
      return { error: UV_ENOENT, status: null, signal: null, output: null, pid: 0 };
    const { denied, status, signal, pid, error, out, err } = ask({ file, args: args.map(String), envPairs, maxBuffer, timeout }); // prettier-ignore
    if (denied) denySpawn(file);
    const result = { status, signal, pid, output: [null, bytesOfAnswer(out), bytesOfAnswer(err)] };
    if (error) result.error = error;
    return result;
  },
};
