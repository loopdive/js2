// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Unix domain sockets between the sockets of the program: a server has a file of its own.
const { library } = requireBuiltin;
const files = library.internalBinding("fs/files");
const nodes = library.internalBinding("fs/nodes");
const { ListeningHandle } = library.internalBinding("net/connection");
const { openOutside } = library.internalBinding("net/outside");
const uv = library.internalBinding("uv");
/** The servers by what is at their path; those whose name starts with a zero byte have no file. */
const servers = new Map();
const isAbstract = (path) => path.startsWith("\0");

/** The number of the error that ends `work`, or what it answers. */
function attempt(work) {
  try {
    return work();
  } catch (reason) {
    if (!(reason instanceof nodes.Refusal)) throw reason;
    return uv[`UV_${reason.code}`];
  }
}

const constants = { SOCKET: 0, SERVER: 1, IPC: 2 };
class Pipe extends ListeningHandle {
  constructor(type) {
    super(type === constants.SERVER ? "PipeServerWrap" : "PipeWrap");
    this.ipc = type === constants.IPC;
  }
  #path;
  #key;

  bind(path) {
    if (this.#path !== undefined) return uv.UV_EINVAL;
    const key = isAbstract(path) ? path : attempt(() => files.makeSocket(path));
    if (key === uv.UV_EEXIST || servers.has(key)) return uv.UV_EADDRINUSE;
    if (typeof key === "number") return key === uv.UV_ENOENT ? uv.UV_EACCES : key;
    servers.set(key, this);
    this.#path = path;
    this.#key = key;
    return 0;
  }
  open(fd) {
    if (library.ipcDescriptor === undefined) return openOutside(fd, this);
    if (this.ipc) {
      if (fd !== library.ipcFd) return uv.UV_EINVAL;
      library.ipcFd = undefined;
    } else if (!library.extraPipes?.has(fd)) return uv.UV_EINVAL;
    library.internalBinding("net/family").open(this, fd);
    this.fd = fd;
    return 0;
  }
  writeUtf8String(request, text, handle) {
    if (handle) {
      const error = this.passHandle?.(handle) ?? uv.UV_ENOTSUP;
      if (error) return error;
    }
    return super.writeUtf8String(request, text);
  }
  listen() {
    return this.#path === undefined ? uv.UV_EINVAL : this.startListening();
  }
  fchmod(mode) {
    return attempt(() => {
      files.setMode(files.stat(this.#path), mode & 1 ? 0o755 | (mode & 2 ? 0o022 : 0) : 0o722);
      return 0;
    });
  }
  connect(request, path) {
    const findServer = () => {
      const key = isAbstract(path) ? path : attempt(() => files.stat(path));
      if (typeof key === "number") return key;
      const server = servers.get(key);
      return server?.isListening ? server : uv.UV_ECONNREFUSED;
    };
    return this.startConnecting(request, findServer, () => new Pipe());
  }
  getsockname(out) {
    out.address = this.#path ?? "";
    return 0;
  }
  setPendingInstances() {}
  close(callback) {
    if (this.#key !== undefined) {
      servers.delete(this.#key);
      // After unlink and rebind the same name can belong to another listener.
      if (typeof this.#key !== "string") {
        attempt(() => {
          if (files.stat(this.#path, false) === this.#key) files.unlink(this.#path);
        });
        this.#key.release?.();
      }
      this.#key = undefined;
    }
    super.close(callback);
  }
}

class PipeConnectWrap {}

module.exports = {
  Pipe,
  PipeConnectWrap,
  constants: { ...constants, UV_READABLE: 1, UV_WRITABLE: 2 },
};
