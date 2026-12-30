// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's child_process has already validated arguments and normalized stdio and environment.
module.exports.spawn = (options) => {
  const { library } = requireBuiltin;
  const { denySpawn } = library.internalBinding("process_wrap");
  const descriptor = library.spawnDescriptor;
  const { file, args, cwd, envPairs, maxBuffer, timeout, stdio } = options;
  if (
    descriptor === undefined ||
    options.shell ||
    options.detached ||
    (cwd != null && typeof cwd !== "string") ||
    options.uid != null ||
    options.gid != null ||
    stdio.length !== 3 ||
    stdio.some((stream) => stream.type !== "pipe" || stream.input != null)
  )
    denySpawn(file);
  const request = { file, args: args.map(String), cwd: cwd ?? undefined, envPairs, maxBuffer, timeout };
  const reply = exchange(request);
  const { readBytes } = library.internalBinding("wasi");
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
  // The host and the WASI guest need not use the same errno numbers.
  if (reply.errorCode) {
    const uv = library.internalBinding("uv");
    result.error = uv["UV_" + reply.errorCode] ?? uv.UV_UNKNOWN;
  } else if (error) result.error = error;
  return result;
};

// Both bindings use the same request frame. Only spawnSync reads output frames after the header.
function exchange(request) {
  const { library } = requireBuiltin;
  const descriptor = library.spawnDescriptor;
  // The root directory is implicit for legacy childPrograms. Poll and signal packets have no file.
  if (request.file !== undefined && request.cwd === undefined && library.cwd !== "/") request.cwd = library.cwd;
  const { readBytes, writeBytes, encode, decode, BYTES_SIZE } = library.internalBinding("wasi");
  function send(data) {
    const message = encode(JSON.stringify(data));
    if (message.length > BYTES_SIZE) throw new RangeError("child process request too large");
    writeBytes(descriptor, message);
    return JSON.parse(decode(readBytes(descriptor, BYTES_SIZE)));
  }
  let reply = send(request);
  if (reply.readMap !== undefined) {
    // Resolve through the guest preopens at launch, including newly created symlinks.
    const fs = requireBuiltin("fs");
    let packageMap;
    try {
      const filename = fs.realpathSync.native(reply.readMap);
      const info = fs.statSync(filename);
      if (info.isFile() && info.size <= BYTES_SIZE)
        packageMap = { filename, source: fs.readFileSync(filename, "utf8") };
    } catch {
      // A missing or unreadable map cannot select a linked child.
    }
    if (!packageMap) library.internalBinding("process_wrap").denySpawn(request.file);
    reply = send({ ...request, packageMap });
  }
  if (reply.denied || reply.readMap !== undefined) library.internalBinding("process_wrap").denySpawn(request.file);

  return reply;
}
module.exports.exchange = exchange;
module.exports.child = (id, stdio) => requireBuiltin.library.internalBinding("net/family").child(id, stdio);
