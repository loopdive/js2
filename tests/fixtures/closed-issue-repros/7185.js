var k,
  v,
  o = {};
var out = "";
for ({ a: k, b: o.q } of [{ a: 1, b: 2 }]) out += k + "" + o.q;
for ([v] of [[7]]) out += v;
for (o.z in { m: 1 }) out += o.z;
