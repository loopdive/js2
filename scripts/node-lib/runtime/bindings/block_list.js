// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `SocketAddress` and `BlockList` (`src/node_sockaddr.cc`).
const { groupsOf, isIPv4, canonical, unmapped, MAPPED } = requireBuiltin.library.internalBinding("net/addresses");
const AF_INET = 2;
const AF_INET6 = 10;
const IPV6_BITS = 128;
const IPV4_BITS = 32;

/** The address as the eight numbers of the IPv6 address that it is or is mapped to. */
const numbersOf = (address) => groupsOf(isIPv4(address) ? `${MAPPED}${address}` : address);
function compare(one, other) {
  const index = one.findIndex((number, at) => number !== other[at]);
  return index < 0 ? 0 : one[index] - other[index];
}
const isInSubnet = (numbers, network, bits) =>
  numbers.every((number, at) => {
    const shift = 16 - Math.min(Math.max(bits - 16 * at, 0), 16);
    return number >> shift === network[at] >> shift;
  });

class SocketAddress {
  #detail;
  constructor(address, port, family, flowlabel) {
    const text = canonical(address);
    if (text === undefined || isIPv4(text) !== (family === AF_INET)) {
      const { ERR_INVALID_ADDRESS } = requireBuiltin("internal/errors").codes;
      throw new ERR_INVALID_ADDRESS();
    }
    this.#detail = { address: text, port, family, flowlabel };
  }
  detail(out) {
    return Object.assign(out, this.#detail);
  }
  flowlabel() {
    return this.#detail.flowlabel;
  }
}

const addressOf = (socketAddress) => socketAddress.detail({}).address;
const nameOf = (address) => (isIPv4(address) ? "IPv4" : "IPv6");

class BlockList {
  /** By the text of each rule, whether it is about the numbers of an address. */
  #rules = new Map();

  #range(start, end) {
    const [from, to] = [addressOf(start), addressOf(end)];
    return { from, to, text: `Range: ${nameOf(from)} ${from}-${to}` };
  }
  #subnet(network, prefix) {
    const address = addressOf(network);
    const bits = isIPv4(address) ? IPV6_BITS - IPV4_BITS + prefix : prefix;
    return { address, bits, text: `Subnet: ${nameOf(address)} ${address}/${prefix}` };
  }
  addAddress(socketAddress) {
    const address = addressOf(socketAddress);
    const own = numbersOf(address);
    this.#rules.set(`Address: ${nameOf(address)} ${address}`, (numbers) => compare(numbers, own) === 0);
  }
  addRange(start, end) {
    const { from, to, text } = this.#range(start, end);
    const [first, last] = [numbersOf(from), numbersOf(to)];
    if (compare(first, last) > 0) return false;
    this.#rules.set(text, (numbers) => compare(numbers, first) >= 0 && compare(numbers, last) <= 0);
    return true;
  }
  addSubnet(network, prefix) {
    const { address, bits, text } = this.#subnet(network, prefix);
    const own = numbersOf(address);
    this.#rules.set(text, (numbers) => isInSubnet(numbers, own, bits));
  }
  removeAddress(socketAddress) {
    const address = addressOf(socketAddress);
    this.#rules.delete(`Address: ${nameOf(address)} ${address}`);
  }
  removeRange(start, end) {
    const { from, to, text } = this.#range(start, end);
    if (compare(numbersOf(from), numbersOf(to)) > 0) return false;
    this.#rules.delete(text);
    return true;
  }
  removeSubnet(network, prefix) {
    this.#rules.delete(this.#subnet(network, prefix).text);
  }
  check(socketAddress) {
    return this.checkString(addressOf(socketAddress));
  }
  checkString(text, family) {
    const address = canonical(text);
    if (address === undefined || (family !== undefined && isIPv4(address) !== (family === AF_INET))) return false;
    const numbers = numbersOf(unmapped(address));
    return [...this.#rules.values()].some((isAbout) => isAbout(numbers));
  }
  clear() {
    this.#rules.clear();
  }
  /** The newest first. */
  getRules() {
    return [...this.#rules.keys()].reverse();
  }
}

module.exports = { AF_INET, AF_INET6, SocketAddress, BlockList };
