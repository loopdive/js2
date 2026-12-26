var out = "";
try {
  out += ["a", , "c"].join("-");
  out += Array.prototype.map.call(["x", , "y"], function (s) {
    return s.toUpperCase();
  }).length;
} catch (e) {
  out += "E";
}
