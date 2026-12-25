var m = new Map();
var out = m.constructor === Map;
out += m[Symbol.toStringTag] + Object.prototype.toString.call(m) + new Set().constructor.name;
