// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 asks no name server: it knows its own machine by name.
const { library } = requireBuiltin;
const { canonical, groupsOf, isIPv4 } = library.internalBinding("net/addresses");
const LOCAL_ADDRESSES = ["127.0.0.1", "::1"];
const ORDERS = { DNS_ORDER_VERBATIM: 0, DNS_ORDER_IPV4_FIRST: 1, DNS_ORDER_IPV6_FIRST: 2 };
Object.assign(module.exports, {
  ...ORDERS,
  AF_INET: 2,
  AF_INET6: 10,
  AF_UNSPEC: 0,
  AI_ADDRCONFIG: 32,
  AI_ALL: 16,
  AI_V4MAPPED: 8,
});
module.exports.GetAddrInfoReqWrap = class GetAddrInfoReqWrap {};
module.exports.getaddrinfo = (request, name, family, hints, order) => {
  const { UV_EAI_NONAME } = library.internalBinding("uv");
  const known = canonical(name) ? [canonical(name)] : name.toLowerCase() === "localhost" ? LOCAL_ADDRESSES : [];
  const addresses = known.filter((address) => family === 0 || isIPv4(address) === (family === 4));
  if (order === ORDERS.DNS_ORDER_IPV6_FIRST) addresses.reverse();
  library.internalBinding("timers").complete(() => {
    if (addresses.length === 0) request.oncomplete(UV_EAI_NONAME);
    else request.oncomplete(null, addresses);
  });
  return 0;
};
module.exports.canonicalizeIP = canonical;
module.exports.convertIpv6StringToBuffer = (text) => {
  const groups = groupsOf(text);
  return groups && requireBuiltin("buffer").Buffer.from(groups.flatMap((group) => [group >> 8, group & 255]));
};
const DNS_PORT = 53;
const QUERIES = "Any A Aaaa Caa Cname Mx Ns Tlsa Txt Srv Ptr Naptr Soa".split(" ").map((type) => `query${type}`);
module.exports.QueryReqWrap = class QueryReqWrap {};
/** Its server is the machine itself, where none listens. */
module.exports.ChannelWrap = class ChannelWrap {
  #servers = [["127.0.0.1", DNS_PORT]];
  getServers() {
    return this.#servers;
  }
  setServers(servers) {
    this.#servers = servers.map(([, address, port]) => [address, port]);
    return 0;
  }
  setLocalAddress(...addresses) {
    if (addresses.every((address) => address === undefined || canonical(address) !== undefined)) return;
    throw new Error("Invalid IP address.");
  }
  cancel() {}
};
for (const name of [...QUERIES, "getHostByAddr"])
  module.exports.ChannelWrap.prototype[name] = (request) => {
    library.internalBinding("timers").complete(() => request.oncomplete("ECONNREFUSED"));
    return 0;
  };
absent(module.exports, ["GetNameInfoReqWrap", "getnameinfo", "strerror"]);
