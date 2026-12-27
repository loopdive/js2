// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// TCP between the sockets of the program, and for the clients that its host lets in (`net/outside.js`): js2 reaches no
// other machine.
const { library } = requireBuiltin;
const { canonical, describe, isAny, isIPv4, isLocal, unmapped, MAPPED } = library.internalBinding("net/addresses");
const { Ports } = library.internalBinding("net/ports");
const { ListeningHandle } = library.internalBinding("net/connection");
const { listenOutside } = library.internalBinding("net/outside");
const uv = library.internalBinding("uv");
const constants = { SOCKET: 0, SERVER: 1, UV_TCP_IPV6ONLY: 1, UV_TCP_REUSEPORT: 2 };
const LARGEST_SERVICE = 255;
const ports = new Ports();

class TCP extends ListeningHandle {
  #place;
  #remote;
  #bindError = 0;
  #isIPv6 = false;
  #service = 0;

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
    listenOutside(this, () => {
      const socket = new TCP(constants.SOCKET);
      socket.#place = { address: this.#place.address, port: this.#place.port };
      // WASI does not say who the client is. The lean `http` gives the same answer (`wasi/lean/http/host.js`).
      socket.#remote = { address: "127.0.0.1", port: 0 };
      return socket;
    });
    return this.startListening();
  }

  #connect(request, address, port) {
    const text = canonical(address);
    if (text === undefined) return uv.UV_EINVAL;
    if (this.#bindError) return this.#bindError;
    const target = isAny(text) ? (isIPv4(text) ? "127.0.0.1" : "::1") : text;
    const findServer = () => {
      if (!isLocal(target)) return uv.UV_ENETUNREACH;
      return ports.at(target, port).find(({ isListening }) => isListening) ?? uv.UV_ECONNREFUSED;
    };
    return this.startConnecting(request, findServer, (server) => {
      this.#place ??= ports.take(this, target, 0);
      if (isAny(this.#place.address)) this.#place.address = target;
      this.#remote = { address: target, port };
      const other = new TCP(constants.SOCKET);
      // A server for both kinds of address sees one of IPv4 as IPv6 maps it.
      const seen = (place) => ({
        address: server.#isIPv6 && isIPv4(place.address) ? `${MAPPED}${place.address}` : place.address,
        port: place.port,
      });
      other.#place = seen(this.#remote);
      other.#remote = seen({ address: unmapped(this.#place.address), port: this.#place.port });
      return other;
    });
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
    ports.give(this.#place);
    super.close(callback);
  }
}

class TCPConnectWrap {}

module.exports = { TCP, TCPConnectWrap, constants };
