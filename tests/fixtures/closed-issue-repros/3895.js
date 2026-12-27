var pe = Object.prototype.propertyIsEnumerable;
var out = "" + pe.call({ a: 1 }, "a") + pe.call([1], "0") + pe.call([1], "length");
