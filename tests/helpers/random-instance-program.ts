// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9508) Random constructors that inherit from each other in several ways, some with a prototype that changes, and
// `instanceof` between all of them and many values.

import { seededPick } from "./seeded-pick.js";

const CONSTRUCTORS = 6;
/** Independent parts of one program, which the compiler sees as one. */
const PARTS = 6;

/** `F` gets its prototype before its first instance: from `P`, or one of its own. */
const PARENTS = [
  "F.prototype = Object.create(P.prototype);",
  "F.prototype = new P(0);",
  "F.prototype = P.prototype;",
  "Object.setPrototypeOf(F.prototype, P.prototype);",
  "F.prototype = { up: 1 };",
  "",
];

/** What happens to a constructor or its prototype once there are instances. */
const CHANGES = [
  "",
  "",
  "F.prototype = {};",
  "F.prototype = P.prototype;",
  "Object.setPrototypeOf(F.prototype, P.prototype);",
  "F.prototype.__proto__ = {};",
  "F.prototype.up = 2;",
];

const VALUES = [
  "null",
  "undefined",
  "1",
  '"a"',
  "{}",
  "[1]",
  "F",
  "F.prototype",
  "Object.create(F.prototype)",
  "Object.create(new F(3))",
  "{ __proto__: F.prototype }",
  "new F(1)",
  "new F(2)",
];

export function randomInstanceProgram(seed: number): string {
  const pick = seededPick(seed);
  const part = (name: string): string => {
    const names = Array.from({ length: CONSTRUCTORS }, (_, index) => `${name}${index}`);
    const between = (code: string, index: number): string =>
      code.replaceAll(/\bF\b/g, names[index]!).replaceAll(/\bP\b/g, names[pick([0, 1, 2, 3, 4, 5]) % index || 0]!);
    const makers = names.map((each, index) =>
      index > 0 && pick([true, false, false])
        ? between(`class F extends P { constructor(a) { super(a); this.${pick(["a", "b"])} = a; } }`, index)
        : `function ${each}(a) { this.a = a; } ${index > 0 ? between(pick(PARENTS), index) : ""}`,
    );
    const value = (): string => pick(VALUES).replaceAll(/\bF\b/g, pick(names));
    const values = Array.from({ length: 7 }, value);
    const changed = pick([1, 2, 3, 4, 5]);
    return `${makers.join("\n")}
var ${name}s = [${names.map((each) => `new ${each}(1)`).join(", ")}, ${values.join(", ")}];
function ${name}Tests(x) { return ${names.map((each) => `(x instanceof ${each} ? 1 : 0)`).join(' + "" + ')} + " "; }
function ${name}Run() {
  var text = "";
  for (var i = 0; i < ${name}s.length; i++) text += ${name}Tests(${name}s[i]);
  return text + ${names.map((each) => `(${name}s[0] instanceof ${each})`).join(" + ")};
}
function ${name}Change() { try { ${between(pick(CHANGES), changed)} } catch (e) { return e.name; } return ""; }
`;
  };
  const parts = Array.from({ length: PARTS }, (_, index) => String.fromCharCode(65 + index).repeat(2));
  return `${parts.map(part).join("\n")}
function test() { return ${parts.map((name) => `${name}Run() + ${name}Change() + ${name}Run()`).join(' + "\\n" + ')}; }`;
}
