const F: any = function (x: any) {
  return x;
};
F["el"] = function (v: any) {
  return "<" + String(v) + ">";
};
var out = F.el(5) + F["el"](6);
