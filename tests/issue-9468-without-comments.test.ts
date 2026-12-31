// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9468: Node's files are shipped without their comments.

import { expect, it } from "vitest";
import { withoutComments } from "../scripts/node-lib/without-comments.mts";

it("#9468 removes comments, and nothing that only looks like one", () => {
  const source = `// first
'use strict';

/**
 * @param {string} a
 */
function f(a /* text */, b) { // why
  return/* one */a + b /*
    two lines */
  // alone
  .length;
}
const t = \`// \${ /* here */ f('/* no */', 1) } /*

  */\`;
const r = /[/*] \\/\\/ x/; // end
const { g, /* unused */ h } = f;
`;
  expect(withoutComments(source)).toBe(`'use strict';

function f(a  , b) { 
  return a + b 
  .length;
}
const t = \`// \${   f('/* no */', 1) } /*

  */\`;
const r = /[/*] \\/\\/ x/; 
const { g,   h } = f;
`);
});

it("#9468 keeps two lines apart where a semicolon is missing", () => {
  expect(withoutComments("let a = 1 /*\n*/ let b = 2")).toBe("let a = 1 \n let b = 2");
});
