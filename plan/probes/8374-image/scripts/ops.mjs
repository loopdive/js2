// ops.mjs: instructions of one dynamic operation in the consumer's own code, ordinary facts against general facts
import { comp } from "./stab.mjs";
const cnt = (b) => {
  let n = 0;
  const w = (x) => {
    if (Array.isArray(x)) {
      x.forEach(w);
      return;
    }
    if (x && typeof x === "object") {
      if (x.op) n++;
      for (const k in x) if (typeof x[k] === "object") w(x[k]);
    }
  };
  w(b);
  return n;
};
const ops = {
  none: "return a;",
  get: "return a.x;",
  getElem: "return a[b];",
  set: "a.x = b;",
  setElem: "a[b] = 1;",
  add: "return a + b;",
  addStr: "return a + 'x';",
  strict: "return a === b;",
  loose: "return a == b;",
  less: "return a < b;",
  minus: "return a - b;",
  call0: "return a();",
  call2: "return a(b, 1);",
  member1: "return a.foo(b);",
  memberPush: "return a.push(b);",
  memberJoin: "return a.join(b);",
  memberToString: "return a.toString();",
  new1: "return new a(b);",
  string: "return String(a);",
  number: "return Number(a);",
  typeOf: "return typeof a;",
  not: "return !a;",
  inOp: "return b in a;",
  inst: "return a instanceof b;",
  del: "return delete a[b];",
  thro: "throw a;",
  tryc: "try { return a.x; } catch (e) { return e; }",
  forin: "for (var k in a) return k;",
  objLit: "return { x: a };",
  arrLit: "return [a, b];",
  thisGet: "return this;",
  args: "return arguments.length;",
};
const src =
  Object.entries(ops)
    .map(([k, b]) => `function p_${k}(a, b) { ${b} }`)
    .join("\n") + `\nvar fns = [${Object.keys(ops).map((k) => "p_" + k)}]; if (fns.length === 1) fns[0](fns, 1);\n`;
const size = async () => {
  const c = await comp(src);
  return [c.cpu, new Map(c.mod.functions.map((f) => [f.name, [cnt(f.body), f.locals.length]]))];
};
const [g, G] = await size();
console.log("general facts:", g, "ms CPU");
for (const k in ops) {
  const x = G.get("p_" + k);
  console.log(k.padEnd(16), x?.join(" locals "));
}
