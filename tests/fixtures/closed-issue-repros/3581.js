function t(s, ...[a, ...r]) {
  return s.raw.length + "|" + a + "|" + r.join();
}
var out = t`x${1}y${2}z${3}`;
