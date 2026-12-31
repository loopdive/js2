// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { moduleFile } from "../shared/contracts/node-library-files.js";

/**
 * The module `id` of Node over js2's lean `part`, for a program that takes `names` of it; one that is not among the
 * `members` of the part is a type. The default export is a constant: the compiler does not follow another value through
 * the import, and then nothing in the program has fixed fields.
 */
export function leanModule(id: string, part: string, members: ReadonlySet<string>, names: Iterable<string>): string {
  const all = [...new Set(names)];
  const values = all.filter((name) => members.has(name)).join(", ");
  const types = all.filter((name) => !members.has(name)).map((name) => `const ${name} = undefined;\n`);
  return `// @ts-nocheck
import { ${values} } from ${JSON.stringify(moduleFile(part))};
${types.join("")}export { ${all.join(", ")} };
const ${id} = { ${values} };
export default ${id};
`;
}
