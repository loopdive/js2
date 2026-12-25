// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Which socket of the program has which port: `new Ports()` for each protocol. */
const { isAny, isIPv4, unmapped } = requireBuiltin.library.internalBinding("net/addresses");
const FIRST_FREE_PORT = 32768;
const LAST_PORT = 65535;

/** Whether a socket at `bound` hears what comes for `address`. */
function hears({ address: bound, isOnlyIPv6 }, address) {
  if (bound === "::") return !(isOnlyIPv6 && isIPv4(unmapped(address)));
  if (bound === "0.0.0.0") return isIPv4(unmapped(address));
  return unmapped(bound) === unmapped(address);
}

module.exports.Ports = class Ports {
  /** By port. */
  #places = new Map();
  #lastFree = FIRST_FREE_PORT - 1;

  #with(port) {
    return this.#places.get(port) ?? [];
  }
  #isTaken(place) {
    return this.#with(place.port).some(
      (other) => !(other.isShared && place.isShared) && (hears(other, place.address) || hears(place, other.address)),
    );
  }
  /** Gives `handle` the port, any free one for 0; undefined where another has it. */
  take(handle, address, port, { isOnlyIPv6 = false, isShared = false } = {}) {
    const place = { handle, address, port, isOnlyIPv6, isShared };
    while (port === 0 && (place.port === 0 || this.#isTaken(place))) {
      this.#lastFree = this.#lastFree === LAST_PORT ? FIRST_FREE_PORT : this.#lastFree + 1;
      place.port = this.#lastFree;
    }
    if (this.#isTaken(place)) return undefined;
    this.#places.set(place.port, [...this.#with(place.port), place]);
    return place;
  }
  give(place) {
    if (place === undefined) return;
    const others = this.#with(place.port).filter((other) => other !== place);
    if (others.length > 0) this.#places.set(place.port, others);
    else this.#places.delete(place.port);
  }
  /** The sockets that hear what comes for `address`: the one for just this address before those for any. */
  at(address, port) {
    const places = this.#with(port).filter((place) => hears(place, address));
    return places.sort((one, other) => isAny(one.address) - isAny(other.address)).map(({ handle }) => handle);
  }
};
