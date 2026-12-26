var has = function (o, k) {
  return Object.prototype.hasOwnProperty.call(o, k);
};
var a = [0];
a.length = 3;
var b = [].concat(a, [,], [5]);
var dyn = [1, "x", {}];
var out = [has(dyn, 0), has(dyn, "2"), has(dyn, 3), b.length, has(b, 0), has(b, 1), has(b, 3), has(b, 4), b[1]].join(
  "|",
);
