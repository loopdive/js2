// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile CPython's regex VM, bytecode validator and Unicode character predicates together.
import { readFileSync } from "node:fs";
import { checkedSource, section, compile, generated } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const sre = (file, digest) => checkedSource(root, "Modules/_sre/" + file, digest);
const engine = sre("sre.c", "6d847eb25d5c50e3b33dcb2e39accd9c73f619c2d211a34ed32bb93e9c7299a8");
const header = sre("sre.h", "5e49a18e7ef0d12ecc7ff96b3875beb82d84972b8d2259ef121df0f55b1c0ffb");
const template = sre("sre_lib.h", "76fd1821d57aa02bd02734f30206eee42008649143a443c1167a64239bca5bd3");
const constants = sre("sre_constants.h", "47ea6d1cf1929dda7f43b862c428cb2793f475d0f36a16b3e65099fa12bf1c4a");
const types = checkedSource(
  root,
  "Objects/unicodectype.c",
  "9d7a35ac40018ad087c5d2d15f8214d5831456947d858e5b5c0cd9d529e4ce61",
);
const table = checkedSource(
  root,
  "Objects/unicodetype_db.h",
  "14ec556848551d98523554080f2d09f6d0a64c83854f43b92c51e10440af2134",
);
const input = readFileSync(new URL("sre.c", import.meta.url), "utf8")
  .replace('#include "types.h"', () =>
    types.slice(types.indexOf("#define ALPHA_MASK")).replace('#include "unicodetype_db.h"', () => table),
  )
  .replace('#include "state.h"', () =>
    [
      constants,
      section(header, "#define SRE_CODE Py_UCS4", "typedef struct {"),
      section(header, "typedef struct SRE_REPEAT_T", "} SRE_STATE;") + "} SRE_STATE;",
    ].join("\n"),
  )
  .replace('#include "matcher.h"', () =>
    [
      section(engine, "#define SRE_CODE_BITS", "/* generate 8-bit version */"),
      section(engine, "/* generate 32-bit unicode version */", '#include "sre_lib.h"'),
      template,
      section(
        engine,
        "/* Defining this one enables tracing of the validator */",
        "static int\n_validate(PatternObject",
      ),
    ].join("\n"),
  );
generated("sre", compile(sdk, input), flag);
