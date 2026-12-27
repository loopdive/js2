state = {"n": 0, "log": []}
current = None
def bump(by):
    global current
    state["n"] += by
    state["log"].append(by)
    current = state["log"]
    return current
def early(xs):
    for x in xs:
        for y in x:
            if y == "stop":
                return x
            if y is None:
                break
            if y == 0:
                continue
            bump(y)
    while xs:
        xs = xs[1:]
        if len(xs) == 1:
            break
    return xs
print(early([[1, 2], [0, None, 5], [3.5, 0]]))
print(early([(1, "stop"), "x"]) if state["n"] > 100 else state)
print(current, current is state["log"])
def risky(n):
    out = []
    for i in range(n):
        try:
            v = [1, 0, "a", None][i % 4]
            out.append(10 / v)
        except ZeroDivisionError:
            out.append("zero")
        except TypeError as error:
            out.append(str(error))
        finally:
            out.append(i)
    return out
print(risky(4))
def matrix(n):
    m = [[i * j for j in range(n)] for i in range(n)]
    t = [[row[i] for row in m] for i in range(n)]
    return m == t, [sum(r) for r in m], {str(k): v for k, v in enumerate(m)}
print(matrix(3))
def swap(a, b):
    a, b = b, a
    a = [a, a]
    x = a[0]
    a = x
    (p, q), r = (a, b), [b]
    return p, q, r
print(swap("l", [1]))
def pick(c, a, b):
    r = a if c else [b]
    s = c and a or b
    t = not c
    return r, s, t, a if a else None
print(pick(0, 1, "z"), pick([1], 1, "z"))
def deep(n, acc=None):
    acc = acc or []
    if n == 0:
        return acc
    return deep(n - 1, acc + [n])
print(deep(5))
def text(v):
    return f"{v}", f"{v!r}", f"{v:>4}" if isinstance(v, str) else "-", "a" + str(v), len(str(v)), "%s" % v if v != () else ""
print(text("x"), text(1.0), text("😀"))
def words(s):
    c = {}
    for w in s.split():
        c[w] = c.get(w, 0) + 1
    return sorted(c.items(), key=None)
print(words("b a b"))
print([x if x else "none" for x in [1, "", None, 0.0]], (1, "a", [2])[1:], max([1, 2.5], [1, 3]))
def ops(a, b):
    return a + b, a - b, a * b, a / b, a // b, a % b, a ** b, -a, a < b, a <= b, a != b
print(ops(7, 2), ops(-7.5, 2), ops(2**70, 3))
def z(xs):
    del xs[0], xs[-1]
    xs[0:1] = ["q", "r"]
    xs[0] *= 2
    return xs
print(z([1, 2, 3, 4]))
TIMES = 50
def churn(n):
    keep = a = b = c = None
    for i in range(n):
        try:
            v = [str(i), {"k": [i, 2.5]}, (i, "x")]
            w = v[1]["k"] if i % 2 else v[0]
            a, b, c = v
            t = [x for x in v if x != a]
            u = {str(k): w for k in t[1]}
            s = f"{w!r}{u}" + "%s" % (b,)
            keep = keep and v or [s, w]
            v += [w]
            v[0] = keep[0]
            if len(v) > 100:
                return v
            v[99]
        except IndexError as e:
            keep = [str(e), a and b, not c]
            continue
        finally:
            q = [keep]
    return keep
print(churn(TIMES))
g = None
for j in range(TIMES):
    g = [j, "a", g if j % 7 else None]
def bits(a, b):
    c = a
    c |= b
    return a | b, a & b, a ^ b, c, a - b
print(bits(6, 3), bits(True, 1))
r = bits({1, 2, "x"}, {2, 5})
def s(n, k):
    return n << k, n >> k, ~n, +n, -n, 1 << k
print(s(5, 2), s(-9, 70), s(True, 1))
print(bits({"a": 1}, {"b": 2.5}) if False else {"a": 1} | {"b": "x"})
