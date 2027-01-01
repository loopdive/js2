// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's `vm` for a program whose scripts js2 does not know when it compiles it: contexts can be made and told apart, and
// running a script in one is what fails. `src/node/library/vm-module.ts` answers a program whose scripts are known.
const { library } = requireBuiltin;
// No property: a frozen object can be a context, and one that inherits from a context is none.
const contexts = new WeakSet();
const { vm_context_no_contextify: PLAIN_GLOBAL } = library.internalBinding("symbols");
absent(module.exports, ["compileFunction", "measureMemory"]);
module.exports.ContextifyScript = class ContextifyScript {
  constructor() {
    library.missing("a vm script whose text is not known when the program is compiled");
  }
};
absent(module.exports.ContextifyScript.prototype, ["runInContext"]);
module.exports.constants = {
  measureMemory: { mode: { SUMMARY: 0, DETAILED: 1 }, execution: { DEFAULT: 0, EAGER: 1 } },
};
module.exports.makeContext = (object) => {
  if (object === PLAIN_GLOBAL)
    library.missing("vm.createContext(vm.constants.DONT_CONTEXTIFY) beside a script whose text is not known");
  contexts.add(object);
  return object;
};
module.exports.isContext = (object) => contexts.has(object);
