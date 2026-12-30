def run(size):
    inside = 0
    for row in range(size):
        for column in range(size):
            a = 3.0 * column / size - 2.25
            b = 3.0 * row / size - 1.5
            x = 0.0
            y = 0.0
            steps = 0
            while steps < 50 and x * x + y * y <= 4.0:
                x, y = x * x - y * y + a, 2.0 * x * y + b
                steps += 1
            if steps == 50:
                inside += 1
    return inside
