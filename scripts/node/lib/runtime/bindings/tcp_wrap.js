// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// TCP between the sockets of the program, and for the clients that its host lets in (`net/outside.js`): js2 reaches no
// other machine.
const { library } = requireBuiltin;
const { canonical, describe, isAny, isIPv4, isLocal, unmapped, MAPPED } = library.internalBinding("net/addresses");
const { Ports } = library.internalBinding("net/ports");
const { ListeningHandle } = library.internalBinding("net/connection");
const { listenOutside, family } = library.internalBinding("net/outside");
const uv = library.internalBinding("uv");
const constants = { SOCKET: 0, SERVER: 1, UV_TCP_IPV6ONLY: 1, UV_TCP_REUSEPORT: 2 };
const LARGEST_SERVICE = 255;
const ports = new Ports();
const listener = (address, port) => ports.at(address, port).find(({ isListening }) => isListening);
function valid(place) {
  return (
    typeof place?.address === "string" &&
    canonical(place.address) === place.address &&
    isLocal(place.address) &&
    Number.isInteger(place.port) &&
    place.port > 0 &&
    place.port <= 65535
  );
}

class TCP extends ListeningHandle {
  constructor(type) {
    super(type === constants.SERVER ? "TCPServerWrap" : "TCPSocketWrap");
  }
  #place;
  #remote;
  #bindError = 0;
  #isIPv6 = false;
  #service = 0;
  #copied = false;
  #released = false;

  // A connected TCP socket may be passed over an IPC channel. Sending a
  // listener or a second copy would require sharing the accept/read queue.
  copyAddresses() {
    if (!this.#remote || this.#copied || this.isClosing) return;
    const local = {},
      remote = {};
    if (this.getsockname(local) || this.getpeername(remote) || !valid(local) || !valid(remote)) return;
    return { local, remote };
  }
  static fromCopy(places) {
    if (!valid(places?.local) || !valid(places.remote)) return;
    const socket = new TCP(constants.SOCKET);
    socket.#place = places.local;
    socket.#remote = places.remote;
    return socket;
  }
  retainCopy() {
    this.#copied = true;
  }
  releaseCopy() {
    this.#copied = false;
    if (this.#released) this.close();
  }

  #bind(address, port, flags = 0) {
    if (this.#place !== undefined) return uv.UV_EINVAL;
    const text = canonical(address);
    if (text === undefined) return uv.UV_EINVAL;
    if (!isLocal(text)) return uv.UV_EADDRNOTAVAIL;
    const isOnlyIPv6 = (flags & constants.UV_TCP_IPV6ONLY) !== 0;
    const isShared = (flags & constants.UV_TCP_REUSEPORT) !== 0;
    this.#place = ports.take(this, text, port, { isOnlyIPv6, isShared });
    // libuv says so when the program listens or asks for the address.
    if (this.#place === undefined) this.#bindError = uv.UV_EADDRINUSE;
    return 0;
  }
  bind(address, port, flags) {
    return this.#bind(address, port, flags & ~constants.UV_TCP_IPV6ONLY);
  }
  bind6(address, port, flags) {
    this.#isIPv6 = true;
    return this.#bind(address, port, flags);
  }
  open() {
    return uv.UV_EINVAL;
  }
  listen() {
    if (this.#bindError) return this.#bindError;
    if (this.#place === undefined) this.#bind("0.0.0.0", 0);
    if (library.familyDescriptor !== undefined && library.spawnDescriptor !== undefined)
      family().accept = TCP.acceptChild;
    listenOutside(this, () => {
      const socket = new TCP(constants.SOCKET);
      socket.#place = { address: this.#place.address, port: this.#place.port };
      // WASI does not say who the client is. The lean `http` gives the same answer (`wasi/lean/http/host.js`).
      socket.#remote = { address: "127.0.0.1", port: 0 };
      return socket;
    });
    return this.startListening();
  }

  static acceptChild(places) {
    if (!valid(places?.server) || !valid(places?.client)) return;
    const server = listener(places.server.address, places.server.port);
    if (!server) return;
    const socket = server.#accepted(places.server, places.client);
    server.accept(socket);
    return socket;
  }

  #accepted(local, remote) {
    const other = new TCP(constants.SOCKET);
    const seen = (address, port) => ({
      address: this.#isIPv6 && isIPv4(address) ? `${MAPPED}${address}` : address,
      port,
    });
    other.#place = seen(local.address, local.port);
    other.#remote = seen(unmapped(remote.address), remote.port);
    return other;
  }

  #prepare(target, port) {
    if (!this.#place) {
      this.#place = ports.take(this, target, 0);
      // The parent and child allocate ephemeral ports independently.
      if (this.#place.port === port) {
        ports.give(this.#place);
        this.#place = ports.take(this, target, 0);
      }
    }
    if (isAny(this.#place.address)) this.#place.address = target;
    this.#remote = { address: target, port };
  }

  #connect(request, address, port) {
    const text = canonical(address);
    if (text === undefined) return uv.UV_EINVAL;
    if (this.#bindError) return this.#bindError;
    const target = isAny(text) ? (isIPv4(text) ? "127.0.0.1" : "::1") : text;
    const findServer = () => {
      if (!isLocal(target)) return uv.UV_ENETUNREACH;
      return listener(target, port) ?? uv.UV_ECONNREFUSED;
    };
    const connectOutside =
      library.familyDescriptor !== undefined && library.spawnDescriptor === undefined
        ? (done) => {
            this.#prepare(target, port);
            const { address, port: localPort } = this.#place;
            family().connect(this, { server: this.#remote, client: { address, port: localPort } }, done);
          }
        : undefined;
    return this.startConnecting(
      request,
      findServer,
      (server) => {
        this.#prepare(target, port);
        return server.#accepted(this.#remote, this.#place);
      },
      connectOutside,
    );
  }
  connect(request, address, port) {
    return this.#connect(request, address, port);
  }
  connect6(request, address, port) {
    this.#isIPv6 = true;
    return this.#connect(request, address, port);
  }

  getsockname(out) {
    return this.#bindError || describe(this.#place, out, uv.UV_ENOTCONN);
  }
  getpeername(out) {
    return describe(this.#remote, out, uv.UV_ENOTCONN);
  }
  // What only a network notices.
  setNoDelay() {
    return 0;
  }
  setKeepAlive() {
    return 0;
  }
  setTypeOfService(service) {
    if (service > LARGEST_SERVICE) return uv.UV_EINVAL;
    this.#service = service;
    return 0;
  }
  getTypeOfService() {
    return this.#service;
  }
  reset(callback) {
    ports.give(this.#place);
    return super.reset(callback);
  }
  close(callback) {
    if (this.#copied) {
      this.#released = true;
      if (callback) this.complete(callback);
      return;
    }
    ports.give(this.#place);
    super.close(callback);
  }
}

class TCPConnectWrap {}

module.exports = { TCP, TCPConnectWrap, constants };
