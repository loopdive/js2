var out = "";
[Map.prototype.get, Set.prototype.add, Date.prototype.getTime, WeakMap.prototype.set].forEach(function (f) {
  try {
    f.call({});
    out += "n";
  } catch (e) {
    out += e instanceof TypeError;
  }
});
