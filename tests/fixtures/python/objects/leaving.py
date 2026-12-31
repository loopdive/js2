# (#9882) What a `finally` sees of the variables of a function that returns.
def f(n):
    x = [n, "a"]
    x = x + [2]
    try:
        return len(x)
    finally:
        y = [0, 0, 0, 0]
        print(x, y)
print(f(1))
def g(n):
    x = [n, "a"]
    try:
        return x
    finally:
        x = None
        print([1, 2], "z")
print(g(3))
def h(a):
    z = 0
    for q in a:
        try:
            try:
                return [q]
            finally:
                z = [q, "in"]
                print(z)
        finally:
            print(z, q)
print(h(["u", 2]))
def k(a):
    v = [0, "v"]
    w = "w"
    for q in a:
        try:
            v = [q, 1]
            return v
        finally:
            for w in a:
                break
            if q != "last": continue
    return [v, a, w]
print(k(["u", 2]), k(["last", 3]))
def m(a):
    b = []
    try:
        try:
            return a + [1]
        finally:
            b = [a, "x"]
            raise ValueError("no")
    except ValueError as e:
        print(b, e)
    try:
        b = b + [2]
    finally:
        print(b)
    return b
print(m([5]))
def every(a):
    n = 0
    w = [0]
    for q in a:
        n += 1
        try:
            if n < 3: continue
            return f"{q}{[x for x in a if x != q]}"
        except TypeError as e:
            print("te", e)
        else:
            print("else")
        finally:
            w = [q, n]
            print(w)
    return w
print(every([1, 2]), every([1, 2, "c"]))
def both(x):
    r = [x]
    try:
        try:
            r = r + ["a"]
            x + None
        except TypeError:
            r = r + ["b"]
            return r
        finally:
            r = r + ["c"]
            print(r)
    finally:
        r = r + ["d"]
        print(r)
    return 0
print(both(1))
def again(x):
    r = [x]
    while True:
        try:
            return r
        finally:
            try:
                r = r + [1]
            finally:
                r = r + ["e"]
            if len(r) > 1: break
    try:
        r = r + ["later"]
    finally:
        print(r)
    return r
print(again("s"))
def void(x):
    y = [x, 1]
    try:
        if x: return
        y = y + [3]
    finally:
        print(y)
    print("end", y)
void(1); void("")
