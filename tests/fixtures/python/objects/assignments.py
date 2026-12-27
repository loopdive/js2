# Assignments to several targets: from left to right, and each target holds the value whatever the next one replaces.
def parameters(a):
    c = a = 5
    print(a, c)


x = 1


def leaves_the_module(q):
    y = x = q
    print(y, x)


def order(q):
    d = {}
    i = 0
    i = d[i] = q
    print(d, i)


def replaced(n):
    a = 0
    b = 0
    x = [n, "v"]
    b = (x, a) = x
    y = ["other"] * 30
    print(b, a, y[0])
    x = [n, "w"]
    (x, a) = z = x
    y = ["other"] * 30
    print(z, x, a, y[1])


g = None


def replace(n):
    global g
    g = ["replaced", n]
    return n


def by_a_call(n):
    global g
    d = {}
    g = d[replace(n)] = [n, "v"]
    y = ["other"] * 30
    print(g, d, y[2])


parameters(1)
leaves_the_module(2)
print(x)
order(7)
replaced(3)
by_a_call(4)


def texts(s):
    print(len(s), repr(s), repr("\ud800"), len("\ud800"), "😀" + s[0])


texts("a\ud800b")


def integers(q):
    print(int(q * 1e17), round(q * 1e17), "end", sep=None, end=None)
    s = None
    print(1, 2, sep=s, end=s)
    print(1, 2, sep="-" if q else s, end="!")


integers(1.5)
