def search(n: int, wanted: int) -> int:
    for i in range(n):
        if i == wanted:
            break
    else:
        return -1
    return i

def walk(n: int, stop: int) -> int:
    total = 0
    while n > 0:
        n -= 1
        if n == stop:
            result = total
            break
        if n % 2:
            continue
        total += n
    else:
        result = -total - 1
    return result

def nested(n: int) -> int:
    count = 0
    for i in range(n):
        for j in range(2):
            if i == j:
                break
        else:
            if i == 2:
                continue
            break
        count += 1
    else:
        count += 10
    return count

print(search(0, 0), search(4, 2), search(3, 5))
print(walk(0, 0), walk(6, 3), walk(6, -1))
print(nested(0), nested(1), nested(2), nested(3), nested(4))

def chooser(n: int) -> int:
    for x in [2, 4, 6]:
        if x == n:
            return x
    else:
        return -1

for word in "abc":
    if word == "b":
        break
else:
    print("wrong")
for word in "":
    print("wrong")
else:
    print("empty")
while True:
    break
else:
    print("wrong")
print(chooser(4), chooser(3))
for i in range(0):
    pass
else:
    answer = 42
print(answer)
for i in range(2):
    print(i)
    break
else:
    print("wrong")
