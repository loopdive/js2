// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// UDP between the sockets of the program: js2 reaches no other machine.
const { library } = requireBuiltin;
const { canonical, isAny, isIPv4, isLocal, isMulticast } = library.internalBinding("net/addresses");
const { Ports } = library.internalBinding("net/ports");
const { HandleWrap } = library.internalBinding("handle_wrap");
const uv = library.internalBinding("uv");
const constants = { UV_UDP_IPV6ONLY: 1, UV_UDP_REUSEADDR: 4, UV_UDP_REUSEPORT: 64 };
const LONGEST_MESSAGE = 65507;
const BROADCAST = "255.255.255.255";
/** Linux doubles what a program asks for, and has this as its least and as its usual. */
const LEAST_BUFFER = 2304;
const USUAL_BUFFER = 212992;
const ports = new Ports();

const isTimeToLive = (hops, least) => hops >= least && hops <= 255;
const statusOf = (isValid) => (isValid ? 0 : uv.UV_EINVAL);

class UDP extends HandleWrap {
  #place;
  #remote;
  #isReceiving = false;
  #isBroadcasting = false;
  #isHeardByItself = true;
  #groups = new Set();
  #bufferSizes = [USUAL_BUFFER, USUAL_BUFFER];
  fd = -1;

  #bind(address, port, flags) {
    if (this.#place !== undefined) return uv.UV_EINVAL;
    const text = canonical(address);
    if (text === undefined) return uv.UV_EINVAL;
    if (!isLocal(text) && !isMulticast(text)) return uv.UV_EADDRNOTAVAIL;
    const isOnlyIPv6 = (flags & constants.UV_UDP_IPV6ONLY) !== 0;
    const isShared = (flags & (constants.UV_UDP_REUSEADDR | constants.UV_UDP_REUSEPORT)) !== 0;
    this.#place = ports.take(this, text, port, { isOnlyIPv6, isShared });
    return this.#place === undefined ? uv.UV_EADDRINUSE : 0;
  }
  bind(address, port, flags) {
    return this.#bind(address, port, flags & ~constants.UV_UDP_IPV6ONLY);
  }
  bind6(address, port, flags) {
    return this.#bind(address, port, flags);
  }
  open() {
    return uv.UV_EINVAL;
  }
  #connect(address, port, any) {
    if (this.#remote !== undefined) return uv.UV_EISCONN;
    const text = canonical(address);
    if (text === undefined) return uv.UV_EINVAL;
    if (!isLocal(text)) return uv.UV_ENETUNREACH;
    if (this.#place === undefined) this.#bind(any, 0, 0);
    this.#remote = { address: text, port };
    return 0;
  }
  connect(address, port) {
    return this.#connect(address, port, "0.0.0.0");
  }
  connect6(address, port) {
    return this.#connect(address, port, "::");
  }
  disconnect() {
    if (this.#remote === undefined) return uv.UV_ENOTCONN;
    this.#remote = undefined;
    return 0;
  }

  /** The length and one, as for a message that the system took at once. */
  #send(list, port, address, any) {
    const target = address === undefined ? this.#remote : { address: canonical(address), port };
    if (target === undefined) return uv.UV_EDESTADDRREQ;
    if (target.address === undefined) return uv.UV_EINVAL;
    const { Buffer } = requireBuiltin("buffer");
    const parts = list.map(({ buffer, byteOffset, byteLength }) => Buffer.from(buffer, byteOffset, byteLength));
    const message = Buffer.concat(parts);
    if (message.length > LONGEST_MESSAGE) return uv.UV_EMSGSIZE;
    if (target.address === BROADCAST && !this.#isBroadcasting) return uv.UV_EACCES;
    if (this.#place === undefined) this.#bind(any, 0, 0);
    this.#deliver(message, target);
    return message.length + 1;
  }
  #deliver(message, { address, port }) {
    const isToMany = isMulticast(address) || address === BROADCAST;
    if (!isToMany && !isLocal(address)) return;
    const target = isAny(address) ? (isIPv4(address) ? "127.0.0.1" : "::1") : address;
    const heard = isToMany
      ? ports.at(isIPv4(address) ? "0.0.0.0" : "::", port).filter((other) => other.#isMember(address, this))
      : ports.at(target, port).slice(0, 1);
    const from = this.#place;
    const sender = isAny(from.address) && !isToMany ? target : isAny(from.address) ? "127.0.0.1" : from.address;
    const isKnown = heard.filter((other) => other.#accepts({ address: sender, port: from.port }));
    for (const other of isKnown) {
      const origin = { address: sender, family: isIPv4(sender) ? "IPv4" : "IPv6", port: from.port };
      if (other.#isReceiving) other.report("onmessage", message.length, other, message, origin);
    }
    if (heard.length === 0 && this.#remote !== undefined && this.#isReceiving)
      this.report("onmessage", uv.UV_ECONNREFUSED, this);
  }
  #isMember(group, sender) {
    if (group === BROADCAST) return true;
    return this.#groups.has(group) && (this !== sender || this.#isHeardByItself);
  }
  #accepts({ address, port }) {
    return this.#remote === undefined || (this.#remote.address === address && this.#remote.port === port);
  }
  send(request, list, count, port, address) {
    return this.#send(list, port, address, "0.0.0.0");
  }
  send6(request, list, count, port, address) {
    return this.#send(list, port, address, "::");
  }
  recvStart() {
    this.#isReceiving = true;
    this.setActive(true);
    return 0;
  }
  recvStop() {
    this.#isReceiving = false;
    this.setActive(false);
    return 0;
  }

  #describe(place, out) {
    if (place === undefined) return uv.UV_EBADF;
    Object.assign(out, { address: place.address, family: isIPv4(place.address) ? "IPv4" : "IPv6", port: place.port });
    return 0;
  }
  getsockname(out) {
    return this.#describe(this.#place, out);
  }
  getpeername(out) {
    return this.#remote === undefined ? uv.UV_ENOTCONN : this.#describe(this.#remote, out);
  }
  /** Of what comes, or else of what goes; a `size` of 0 only asks. */
  bufferSize(size, isReceived, context) {
    const isTooLarge = size > 0x7fffffff;
    if (this.#place === undefined || isTooLarge) {
      const code = isTooLarge ? "EINVAL" : "EBADF";
      const message = library.internalBinding("uv").getErrorMessage(uv[`UV_${code}`]);
      const syscall = isReceived ? "uv_recv_buffer_size" : "uv_send_buffer_size";
      Object.assign(context, { errno: uv[`UV_${code}`], code, message, syscall });
      return undefined;
    }
    const kind = isReceived ? 0 : 1;
    if (size > 0) this.#bufferSizes[kind] = Math.max(2 * Math.min(size, USUAL_BUFFER), LEAST_BUFFER);
    return this.#bufferSizes[kind];
  }
  getSendQueueSize() {
    return 0;
  }
  getSendQueueCount() {
    return 0;
  }

  setBroadcast(isOn) {
    if (this.#place === undefined) return uv.UV_EBADF;
    this.#isBroadcasting = isOn !== 0;
    return 0;
  }
  setTTL(hops) {
    return this.#place === undefined ? uv.UV_EBADF : statusOf(isTimeToLive(hops, 1));
  }
  setMulticastTTL(hops) {
    return this.#place === undefined ? uv.UV_EBADF : statusOf(isTimeToLive(hops, 0));
  }
  setMulticastLoopback(isOn) {
    if (this.#place === undefined) return uv.UV_EBADF;
    this.#isHeardByItself = isOn !== 0;
    return 0;
  }
  setMulticastInterface(address) {
    if (this.#place === undefined) return uv.UV_EBADF;
    const text = canonical(address);
    if (text === undefined || isIPv4(text) !== isIPv4(this.#place.address)) return uv.UV_EINVAL;
    return isLocal(text) ? 0 : uv.UV_EADDRNOTAVAIL;
  }
  addMembership(group) {
    const text = canonical(group);
    if (text === undefined || !isMulticast(text)) return uv.UV_EINVAL;
    if (this.#groups.has(text)) return uv.UV_EADDRINUSE;
    this.#groups.add(text);
    return 0;
  }
  dropMembership(group) {
    const text = canonical(group);
    if (text === undefined || !isMulticast(text)) return uv.UV_EINVAL;
    return this.#groups.delete(text) ? 0 : uv.UV_EADDRNOTAVAIL;
  }
  addSourceSpecificMembership(source, group) {
    return canonical(source) === undefined ? uv.UV_EINVAL : this.addMembership(group);
  }
  dropSourceSpecificMembership(source, group) {
    return canonical(source) === undefined ? uv.UV_EINVAL : this.dropMembership(group);
  }
  close(callback) {
    ports.give(this.#place);
    super.close(callback);
  }
}

class SendWrap {}

module.exports = { UDP, SendWrap, constants };
