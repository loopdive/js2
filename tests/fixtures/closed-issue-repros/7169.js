var a = [3, 1, 2];
delete a[0];
a.sort();
var out = a.length + a.join() + (2 in a);
