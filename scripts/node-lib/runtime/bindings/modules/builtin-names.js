// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Node's public modules by name, as `BuiltinModule` of internal/bootstrap/realm tells them apart, which needs the binding `builtins`. */
const onlyWithScheme = ["sea", "sqlite", "test", "test/reporters"];
const { builtinIds, optionValues } = requireBuiltin.library;
const hidden = optionValues?.["--experimental-stream-iter"] ? ["quic"] : ["quic", "stream/iter", "zlib/iter"];
const publicIds = builtinIds.filter((id) => !id.startsWith("internal/") && !hidden.includes(id));
const names = publicIds.filter((id) => !onlyWithScheme.includes(id));
const withScheme = publicIds.filter((id) => onlyWithScheme.includes(id)).map((id) => `node:${id}`);

/** The id of the module that a program calls `specifier`, undefined for none. */
function publicId(specifier) {
  if (names.includes(specifier)) return specifier;
  const id = typeof specifier === "string" && specifier.startsWith("node:") ? specifier.slice(5) : undefined;
  return publicIds.includes(id) ? id : undefined;
}

module.exports = { builtinModules: [...names, ...withScheme], publicId };
