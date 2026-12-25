var o = { 0: 0, length: 1 };
Array.prototype.push.call(o, 5);
var out = o.length + "" + o[1];
Array.prototype.fill.call(o, 9);
out += o[0];
