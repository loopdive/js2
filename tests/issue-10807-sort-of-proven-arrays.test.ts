// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10807: `sort` keeps a proven array. */
import { describeArrays, type Program } from "./helpers/array-programs.js";

const PROGRAMS: readonly Program[] = [
  [
    "numbers",
    "const a = [3, 1.5, 2, -0, 7]; a.push(-7); a.sort((x, y) => x - y); return all(a);",
    ["[3, 1.5, 2, -0, 7]"],
  ],
  [
    "int32s with a few other numbers",
    "const a = [3, 1, 2]; a.push(2147483648, -2147483648, -0); a.sort((x, y) => y - x); return all(a);",
    ["[3, 1, 2]"],
  ],
  [
    "holes and undefined",
    "const a = [3, , 1, undefined, 2]; a[7] = 0; const b = a.sort((x, y) => x - y); return show(b === a) + all(a);",
    ["[3, , 1, undefined, 2]"],
  ],
  [
    "equal elements stay in order",
    "const a = []; for (let i = 0; i < 20; i++) a.push(new P(i % 3, i)); a.sort((p, q) => p.x - q.x); let s = ''; for (const p of a) s += p.x + ':' + p.y + ' '; return s;",
    ["[]"],
  ],
  [
    "texts by their code units",
    "const a = ['b', 'a', 'zz', 'Z', '']; a.push('q'); a.sort(); const s = all(a); a.sort((x, y) => (x < y ? 1 : x > y ? -1 : 0)); return s + all(a);",
    ["['b', 'a', 'zz', 'Z', '']"],
  ],
  [
    "numbers as texts",
    "const a = [10, 9, 1, -1, 2.5, 100]; a.push(1e21, -0); a.sort(); return all(a);",
    ["[10, 9, 1, -1, 2.5, 100]"],
  ],
  [
    "null and Booleans as texts",
    "const a = [true, null, 'o', 7, false]; a.push('nul'); a.sort(); return all(a);",
    ["[true, null, 'o', 7, false]"],
  ],
  [
    "a function that makes the array longer",
    "const a = [5, 4, 3, 2, 1]; a.sort((x, y) => { if (a.length < 9) a.push(7); return x - y; }); return all(a);",
    ["[5, 4, 3, 2, 1]"],
  ],
  [
    "a function that makes the array shorter",
    "const a = [5, 4, 3, 2, 1]; let n = 0; a.sort((x, y) => { if (n++ < 3) a.pop(); return x - y; }); return all(a);",
    [],
  ],
  [
    "a function that throws",
    "const a = [5, 4, 3]; try { a.sort((x, y) => { a[0] = 9; throw new Error('no'); }); } catch (e) { return e.message + all(a); }",
    ["[5, 4, 3]"],
  ],
  [
    "answers that are no numbers",
    "const a = [1, 2, 3]; a.sort(() => {}); const s = all(a); a.sort((x, y) => String(y - x)); const t = all(a); a.sort((x, y) => ({ valueOf: () => x - y })); return s + t + all(a);",
    ["[1, 2, 3]"],
  ],
  [
    "a named function",
    "const by = function (x, y) { return arguments.length * (y - x); }; const a = [1, 3, 2]; a.sort(by); return all(a) + all(a.slice(1).sort(by));",
    ["[1, 3, 2]", "a.slice(1)"],
  ],
  [
    "nothing to sort",
    "const a = []; let n = 0; a.sort(() => n++); a.push(1); a.sort(() => n++); return n + all(a.sort());",
    ["[]"],
  ],
  [
    "arguments that are no function",
    "const a = [2, 1]; try { a.sort(p.x); } catch (e) { return show(e instanceof TypeError) + all(a.sort(undefined)); }",
    [],
  ],
  ["elements with texts of their own", "const a = [new P(2, 1), new P(1, 1)]; a.sort(); return show(a[0].x);", []],
  [
    "a function that makes an array with holes shorter",
    "const a = [3, , 1, 2]; a.push(5); let n = 0; a.sort((x, y) => { if (n++ < 1) a.pop(); return x - y; }); const b = [3, , 1, 2, ,]; b.sort((x, y) => { b.length = 0; return x - y; }); return all(a) + all(b);",
    [],
  ],
  [
    "holes that the console prints",
    "const a = [3, , 1]; a.push(undefined); a.sort((x, y) => x - y); if (p.x > 5) console.log(a); return all(a);",
    [],
  ],
  [
    "numbers that the console prints",
    "const a = [3, 1]; a.push(2); a.sort(); if (p.x > 5) console.log(a); return all(a);",
    [],
  ],
  [
    "an element far away",
    "const a = [3, 1]; a[9000000] = 2; a.sort((x, y) => x - y); return a.length + show(a[2]) + show(a[3]) + show(a[9000000]);",
    ["[3, 1]"],
  ],
];

describeArrays("#10807 sort of proven arrays", PROGRAMS);
