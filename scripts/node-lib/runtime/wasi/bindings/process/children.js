// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Processes that a WASI command starts: its host starts the command itself anew, where it may (`src/run/command-port.ts`),
 * and nothing else. A question goes to a descriptor of its own, and so does the answer.
 */
const { library } = requireBuiltin;
const { HostStream } = library.internalBinding("net/host-stream");
const { waitForEnd } = library.internalBinding("process/synchronous");
const { denySpawn } = library.internalBinding("process/denial");
const { UV_E2BIG, UV_ENOENT, UV_ENOTSUP, UV_EOF } = library.internalBinding("uv");
const { readBytes, writeBytes, encode, decode, BYTES_SIZE } = library.internalBinding("wasi");

/** What the host answers. */
function ask(question) {
  const request = encode(JSON.stringify(question));
  if (request.length > BYTES_SIZE) return { error: UV_E2BIG };
  writeBytes(library.spawnDescriptor, request);
  return JSON.parse(decode(readBytes(library.spawnDescriptor, BYTES_SIZE)));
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

/**
 * Starts a process: its number, its pipes with their descriptors and the places they have in `stdio`, the descriptor
 * that tells its end, and what signals it. Or the number of an error.
 */
function start(options) {
  const { file, args, envPairs, stdio } = options;
  const isPossible = canStart(options);
  if (file !== library.process.execPath) return UV_ENOENT;
  const streams = stdio.map(kindOf);
  if (!isPossible || streams.includes(undefined)) return UV_ENOTSUP;
  const { pid, error, first, denied } = ask({ file, args: args.map(String), envPairs, streams });
  if (denied) denySpawn(file);
  if (error) return error;
  const pipes = streams.flatMap((kind, index) => (kind === "pipe" ? [{ index, descriptor: first + index }] : []));
  return { pid, pipes, ending: first + streams.length, kill: (signal) => ask({ kill: pid, signal }).error };
}

module.exports = {
  startChild(options, ended) {
    const { stdio } = options;
    const started = start(options);
    if (typeof started === "number") {
      // As in Node the program can read from its pipes all the same, and finds their end.
      for (const { handle, type } of stdio) if (handle && type !== "wrap") handle.finish(UV_EOF);
      return started;
    }
    for (const { index, descriptor } of started.pipes) stdio[index].handle.open(descriptor);
    new Ending(started.ending, ended);
    return started;
  },
  runChild(options) {
    const started = start(options);
    if (typeof started === "number") return { error: started, status: null, signal: null, output: null, pid: 0 };
    const { pid, pipes, ending, kill } = started;
    return { pid, ...waitForEnd(options, pipes, ending, kill) };
  },
};
