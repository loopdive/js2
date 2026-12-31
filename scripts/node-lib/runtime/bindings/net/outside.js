// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { UV_EINVAL } = requireBuiltin.library.internalBinding("uv");
/** Gives `server` the connections from outside the program, each to a handle that `makeSocket` makes: here none come. */
module.exports.listenOutside = () => {};
/** Makes a stream of the host the other end of a handle: here there is none. */
module.exports.openOutside = () => UV_EINVAL;
