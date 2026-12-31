import math


class Body:
    def __init__(self, x, y, z, vx, vy, vz, mass):
        self.x = x
        self.y = y
        self.z = z
        self.vx = vx
        self.vy = vy
        self.vz = vz
        self.mass = mass


def planets():
    return [
        Body(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 39.47841760435743),
        Body(4.84143144246472, -1.16032004402742, -0.10362204447112, 0.6063263929958, 2.81198684491626, -0.02521836165988, 0.03769367487038),
        Body(8.34336671824458, 4.1247985641243, -0.4035234171143, -1.01077434617879, 1.82566237123041, 0.0084157613765, 0.01128632613196),
        Body(12.8943695621391, -15.1111514016986, -0.22330757889266, 1.08279100644153, 0.86871301816961, -0.01083263740136, 0.00172372405705),
        Body(15.3796971148509, -25.9193146099879, 0.17925877295037, 0.97909073224389, 0.59469899864767, -0.03475595551624, 0.0020336868699),
    ]


def advance(bodies, step):
    for i in range(len(bodies)):
        first = bodies[i]
        for j in range(i + 1, len(bodies)):
            second = bodies[j]
            dx = first.x - second.x
            dy = first.y - second.y
            dz = first.z - second.z
            distance = math.sqrt(dx * dx + dy * dy + dz * dz)
            force = step / (distance * distance * distance)
            first.vx -= dx * second.mass * force
            first.vy -= dy * second.mass * force
            first.vz -= dz * second.mass * force
            second.vx += dx * first.mass * force
            second.vy += dy * first.mass * force
            second.vz += dz * first.mass * force
    for body in bodies:
        body.x += step * body.vx
        body.y += step * body.vy
        body.z += step * body.vz


def energy(bodies):
    total = 0.0
    for i in range(len(bodies)):
        body = bodies[i]
        total += 0.5 * body.mass * (body.vx * body.vx + body.vy * body.vy + body.vz * body.vz)
        for j in range(i + 1, len(bodies)):
            other = bodies[j]
            dx = body.x - other.x
            dy = body.y - other.y
            dz = body.z - other.z
            total -= body.mass * other.mass / math.sqrt(dx * dx + dy * dy + dz * dz)
    return total


def run(size):
    bodies = planets()
    for _step in range(size):
        advance(bodies, 0.01)
    return energy(bodies)
