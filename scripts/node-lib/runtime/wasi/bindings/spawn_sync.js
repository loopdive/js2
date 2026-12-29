// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's child_process has already validated arguments and normalized stdio and environment.
function deny(file) {
  const error = new Error("The command has no permission to start this child process");
  error.code = "ERR_ACCESS_DENIED";
  error.permission = "ChildProcess";
  error.resource = file;
  throw error;
}

const unavailable = {};
absent(unavailable, ["spawn"]);
module.exports.spawn = (options) => {
  const { library } = requireBuiltin;
  const descriptor = library.spawnDescriptor;
  if (descriptor === undefined) return unavailable.spawn(options);
  const { file, args, envPairs, maxBuffer, timeout, stdio } = options;
  if (
    options.shell ||
    options.detached ||
    options.cwd != null ||
    options.uid != null ||
    options.gid != null ||
    stdio.length !== 3 ||
    stdio.some((stream) => stream.type !== "pipe" || stream.input != null)
  )
    deny(file);
  const { readBytes, writeBytes, encode, decode, BYTES_SIZE } = library.internalBinding("wasi");
  const request = encode(JSON.stringify({ file, args: args.map(String), envPairs, maxBuffer, timeout }));
  if (request.length > BYTES_SIZE) throw new RangeError("child process request too large");
  writeBytes(descriptor, request);
  const reply = JSON.parse(decode(readBytes(descriptor, BYTES_SIZE)));
  if (reply.denied) deny(file);

  const { Buffer } = requireBuiltin("buffer");
  function stream(length) {
    const bytes = Buffer.alloc(length);
    let at = 0;
    while (at < length) {
      const part = readBytes(descriptor, length - at);
      if (part.length === 0) throw new Error("incomplete child process output");
      bytes.set(part, at);
      at += part.length;
    }
    return bytes;
  }
  const { status, signal, pid, error } = reply;
  const result = { status, signal, pid, output: [null, stream(reply.out), stream(reply.err)] };
  if (error) result.error = error;
  return result;
};
