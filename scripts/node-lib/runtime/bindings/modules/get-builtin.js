// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { validateString } = requireBuiltin("internal/validators");
const { publicId } = requireBuiltin.library.internalBinding("modules/builtin-names");

/** As in internal/modules/helpers. One that the program does not hold throws, where Node has it. */
module.exports.getBuiltinModule = (specifier) => {
  validateString(specifier, "id");
  const id = publicId(specifier);
  return id === undefined ? undefined : requireBuiltin(id);
};
