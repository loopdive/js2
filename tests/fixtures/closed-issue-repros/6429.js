var foo = function () {};
var out = foo.name;
function bar() {}
out += bar.name;
var o = { baz: () => 1 };
out += o.baz.name;
let q = class {};
out += q.name;
