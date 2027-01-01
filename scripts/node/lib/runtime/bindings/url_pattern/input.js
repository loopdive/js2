// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// URL Pattern Standard, canonicalization and processing a URLPatternInit.
// Copy the URL binding's offsets immediately. They are shared by all its operations.
const url = requireBuiltin.library.internalBinding("url");
const { escapePattern } = requireBuiltin.library.internalBinding("url_pattern/tokens");
const special = { __proto__: null, ftp: "21", file: "", http: "80", https: "443", ws: "80", wss: "443" };
const omitted = 0xffffffff;

function split(href) {
  if (typeof href !== "string") throw new TypeError("Invalid URL");
  const [scheme, user, host, end, port, path, search, hash] = url.urlComponents;
  return {
    protocol: href.slice(0, scheme - 1),
    username: href.slice(scheme + 2, user),
    password: href.slice(user + 1, host),
    hostname: href.slice(host + (href[host] === "@" ? 1 : 0), end),
    port: port === omitted ? "" : String(port),
    pathname: href.slice(path, Math.min(search, hash)),
    search: href.slice(search + 1, hash),
    hash: href.slice(hash + 1),
  };
}

function protocol(value) {
  if (value !== "" && !/^[a-z][a-z0-9+.-]*$/i.test(value)) throw new TypeError("Invalid scheme");
  return value.toLowerCase();
}

function hostname(value) {
  if (!value) return "";
  const host = url.domainToASCII(value);
  if (!host) throw new TypeError("Invalid hostname");
  return host;
}

function ipv6(value) {
  if (/[^0-9a-f:[\]]/i.test(value)) throw new TypeError("Invalid IPv6 pattern");
  return value.toLowerCase();
}

function port(value) {
  if (!value) return "";
  // The URL port setter consumes the initial digits and checks the range.
  return split(url.update("x://x/", 3, value)).port;
}

function pathname(value) {
  if (!value) return "";
  // Keep the first character of relative literals, including a leading dot.
  const absolute = value.startsWith("/");
  // A dictionary's pathname preserves backslashes even for an HTTPS pattern.
  const path = split(url.update("x://x/", 6, absolute ? value : "/-" + value)).pathname;
  return absolute ? path : path.slice(2);
}

function opaquePath(value) {
  return value && split(url.parse("x:" + value)).pathname;
}

function encoders(ip, opaque, pattern) {
  return {
    protocol,
    username: (value) => value && split(url.update("https://x/", 4, value)).username,
    password: (value) => value && split(url.update("https://x/", 5, value)).password,
    hostname: ip ? ipv6 : hostname,
    port,
    pathname: opaque ? opaquePath : pathname,
    // Keep an escaped question mark at the start of a pattern literal.
    search: (value) => value && split(url.update("x://x/", 7, pattern ? "?" + value : value)).search,
    hash: (value) => value && split(url.update("x://x/", 8, "#" + value)).hash,
  };
}

function inherit(result, base, pattern) {
  const copy = (key) => {
    result[key] = pattern ? escapePattern(base[key]) : base[key];
  };
  if (result.protocol !== undefined) return;
  copy("protocol");
  if (result.hostname !== undefined) return;
  copy("hostname");
  if (result.port !== undefined) return;
  copy("port");
  if (!pattern && result.username === undefined) {
    copy("username");
    if (result.password === undefined) copy("password");
  }
  if (result.pathname !== undefined) return;
  copy("pathname");
  if (result.search !== undefined) return;
  copy("search");
  if (result.hash === undefined) copy("hash");
}

function processInit(input, pattern) {
  const result = { ...input };
  if (result.protocol?.endsWith(":")) result.protocol = result.protocol.slice(0, -1);
  if (result.search?.startsWith("?")) result.search = result.search.slice(1);
  if (result.hash?.startsWith("#")) result.hash = result.hash.slice(1);
  if (result.baseURL !== undefined) {
    const base = split(url.parse(result.baseURL));
    if (
      result.pathname !== undefined &&
      !result.pathname.startsWith("/") &&
      !(pattern && (result.pathname.startsWith("\\/") || result.pathname.startsWith("{/")))
    ) {
      const prefix = base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1);
      if (base.pathname.startsWith("/")) result.pathname = prefix + result.pathname;
    }
    inherit(result, base, pattern);
  }
  if (!pattern) {
    const scheme = protocol(result.protocol ?? "");
    const encode = encoders(false, !!scheme && special[scheme] === undefined, false);
    for (const key of Object.keys(encode)) result[key] = encode[key](result[key] ?? "");
  }
  if (result.port !== undefined && result.port === special[result.protocol]) result.port = "";
  return result;
}

module.exports.processInit = processInit;
module.exports.special = special;
module.exports.encoders = encoders;
module.exports.protocol = protocol;
module.exports.parse = (text, base) => split(url.parse(text, base));
