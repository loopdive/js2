// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// A packet goes to the supervisor of exactly one child. Its incoming channel determines the peer.
// The first five bytes select the channel, followed by a kind and a per-child connection number.
const { library } = requireBuiltin;
const { readBytes, writeBytes, BYTES_SIZE, encode, decode } = library.internalBinding("wasi");
const { UV_ECONNRESET, UV_ECONNREFUSED, UV_EOF, UV_EPIPE, UV_EAGAIN } = library.internalBinding("uv");
const [OPEN, ACCEPT, REFUSE, DATA, READY, END, RESET, CLOSE] = [1, 2, 3, 4, 5, 6, 7, 8];
const HANDLE = 9;
const PIPE = 0x80000000;
const isPipe = (id) => id >= PIPE && id < PIPE + 32;
const HEADER = 10;
const MAX_CONNECTIONS = 32;
function exchange(bytes) {
  const fd = library.familyDescriptor ?? library.ipcDescriptor ?? library.spawnDescriptor;
  writeBytes(fd, bytes);
  return readBytes(fd, BYTES_SIZE);
}

function packet(child, kind, id, body) {
  const bytes = new Uint8Array(HEADER + (body?.length ?? 0));
  const view = new DataView(bytes.buffer);
  bytes[0] = 255;
  view.setUint32(1, child, true);
  bytes[5] = kind;
  view.setUint32(6, id, true);
  if (body) bytes.set(body, HEADER);
  return exchange(bytes)[0] === 1;
}

// A StreamHandle already buffers reads and queues partial writes. Allow just one unacknowledged
// chunk per direction and delay READY while that buffer is full.
class Peer {
  #waiting = false;
  #owing = false;
  #ended = false;
  isClosing = false;
  constructor(channel, id, end) {
    this.channel = channel;
    this.id = id;
    this.end = end;
    channel.peers.set(id, this);
    if (id && !isPipe(id)) channel.connections++;
    end.join(this);
  }
  send(kind, body) {
    return packet(this.channel.child, kind, this.id, body);
  }
  receive(bytes) {
    if (this.#waiting || !bytes.length) return 0;
    const chunk = bytes.subarray(0, BYTES_SIZE - HEADER);
    if (!this.send(DATA, chunk)) return UV_EPIPE;
    this.#waiting = true;
    return chunk.length;
  }
  flush() {
    if (!this.isClosing && this.#owing && this.end.receiveCapacity >= BYTES_SIZE - HEADER) {
      this.#owing = false;
      this.send(READY);
    }
  }
  finish(status) {
    this.send(status === UV_EOF ? END : RESET);
  }
  fail() {
    this.send(CLOSE);
    this.drop();
  }
  drop() {
    this.isClosing = true;
    if (this.channel.peers.delete(this.id) && this.id && !isPipe(this.id)) this.channel.connections--;
  }
  handleFailure() {
    if (this.isClosing) return;
    this.send(RESET);
    this.handle(RESET);
  }
  handle(kind, bytes) {
    if (kind === DATA && !this.#ended) {
      if (this.#owing || bytes.length > this.end.receiveCapacity) return this.handleFailure();
      this.end.receive(bytes);
      this.#owing = true;
      this.flush();
    } else if (kind === READY) {
      this.#waiting = false;
      this.end.flush();
    } else if (kind === END) {
      this.#ended = true;
      this.end.finish(UV_EOF);
    } else if (kind === RESET || kind === CLOSE) {
      this.drop();
      if (kind === RESET || !this.#ended) this.end.finish(kind === RESET ? UV_ECONNRESET : UV_EOF);
      this.end.fail(UV_EPIPE);
    }
  }
}

function addresses(body) {
  try {
    return JSON.parse(decode(body));
  } catch {
    return;
  }
}

class Channel {
  peers = new Map();
  connections = 0;
  pending = new Map();
  // Channel zero is IPC. Connection requests count up, and the two
  // senders allocate alternating handle numbers from the other end.
  #next;
  get full() {
    return this.connections + this.pending.size >= MAX_CONNECTIONS;
  }
  attach(pipe, fd) {
    const peer = new Peer(this, pipe.ipc ? 0 : PIPE + fd, pipe);
    if (pipe.ipc && library.familyDescriptor !== undefined) pipe.passHandle = (socket) => this.pass(socket);
    const early = library.extraPipes?.get(fd);
    if (early) {
      library.extraPipes.delete(fd);
      for (const [kind, body] of early) peer.handle(kind, body);
    }
  }
  pass(socket) {
    const places = socket.copyAddresses?.();
    if (!places) return library.internalBinding("uv").UV_ENOTSUP;
    const id = this.#next;
    this.#next -= 2;
    if (this.full || !packet(this.child, HANDLE, id, encode(JSON.stringify(places)))) return UV_EAGAIN;
    const Relay = library.internalBinding("net/relay");
    new Peer(this, id, new Relay(socket, BYTES_SIZE - HEADER));
    return 0;
  }
  accept(id, body) {
    const ipc = this.peers.get(0)?.end;
    const socket =
      ipc &&
      !ipc.pendingHandle &&
      !this.full &&
      !this.peers.has(id) &&
      library.internalBinding("tcp_wrap").TCP.fromCopy(addresses(body));
    if (!socket) return packet(this.child, RESET, id);
    new Peer(this, id, socket);
    ipc.pendingHandle = socket;
  }
  constructor(child) {
    this.child = child;
    this.#next = child ? 0xffffffff : 0xfffffffe;
    this.read = new Uint8Array(5);
    this.read[0] = 255;
    new DataView(this.read.buffer).setUint32(1, child, true);
  }
  poll() {
    for (let count = 0; count < 64; count++) {
      const bytes = exchange(this.read);
      if (bytes.length < HEADER) return;
      const kind = bytes[5];
      const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(6, true);
      const body = bytes.subarray(HEADER);
      // Another active stream may have polled before new net.Socket({fd}).
      // Until READY there can be only one DATA followed by END and CLOSE.
      const early = library.extraPipes?.get(id - PIPE);
      if (early) {
        if (early.length < 3) early.push([kind, body]);
      } else if (kind === HANDLE && library.familyDescriptor !== undefined) this.accept(id, body);
      else if (kind === OPEN && this.child) {
        const socket =
          library.familyDescriptor !== undefined &&
          id &&
          !this.full &&
          !this.peers.has(id) &&
          module.exports.accept?.(addresses(body));
        if (!socket) packet(this.child, REFUSE, id);
        else new Peer(this, id, socket).send(ACCEPT);
      } else if (!this.child && (kind === ACCEPT || kind === REFUSE)) {
        const done = this.pending.get(id);
        this.pending.delete(id);
        done?.(kind === ACCEPT);
      } else this.peers.get(id)?.handle(kind, body);
    }
  }
  end() {
    for (const peer of this.peers.values()) peer.handle(CLOSE);
  }
}

// The parent's process handle already polls while the child is alive.
module.exports.child = (id, stdio) => {
  const channel = new Channel(id);
  stdio.forEach((s, fd) => {
    if (s.type === "pipe") channel.attach(s.handle, fd);
  });
  return channel;
};
const parent = new Channel(0);
let next = 0;
let timer;
module.exports.open = (pipe, fd) => {
  parent.attach(pipe, fd);
  watch();
};
module.exports.connect = (end, places, done) => {
  const id = ++next;
  if (parent.full || !packet(0, OPEN, id, encode(JSON.stringify(places)))) return done(UV_EAGAIN);
  parent.pending.set(id, (connected) => {
    if (!connected) return done(UV_ECONNREFUSED);
    if (end.isClosing) packet(0, RESET, id);
    else new Peer(parent, id, end);
    done(0);
  });
  watch();
};
function watch() {
  const { setInterval, clearInterval } = requireBuiltin("timers");
  timer ??= setInterval(() => {
    parent.poll();
    if (!parent.peers.size && !parent.pending.size) {
      clearInterval(timer);
      timer = undefined;
    }
  }, 2).unref();
}
