var proto = { foo: 1 };
var F = function () {};
F.prototype = proto;
var child = new F();
var before = child.foo;
proto.foo = 2;
proto.late = 3;
var out = ["foo" in child, Object.getPrototypeOf(child) === proto, before, child.foo, child.late].join("|");
