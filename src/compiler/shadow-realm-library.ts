// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10175) The library of the proposal ShadowRealm, `src/stdlib/shadow-realm`, which every realm of a program runs. */
import { IS_NO_PROGRAM, REALM_CODE } from "../ir/program/dynamic-realm-code.js";
import { importedModule } from "../ir/realm/realm-module-code.js";
import { SHADOW_REALM as NAME } from "../ir/realm/realm-entry.js";
import { SHADOW_REALM } from "../stdlib/generated/shadow-realm-library.js";
import { librarySupply, type SourceSupply } from "./realm-library-supply.js";

const REALMS = "__js2wasm_shadow_realms";
const MODULE = `const __js2wasm_module_text = (specifier) => ${JSON.stringify(importedModule(""))} + specifier;\n`;
const ASKS = `const __js2wasm_is_no_script = (text) => ${REALM_CODE}(${JSON.stringify(IS_NO_PROGRAM)}, 1, text);\n`;

export const SHADOW_REALM_LIBRARY: SourceSupply = {
  ...librarySupply("shadow-realm", SHADOW_REALM, [NAME]),
  inEveryRealm: () => ({ parameter: REALMS, code: ASKS + MODULE + SHADOW_REALM }),
};
