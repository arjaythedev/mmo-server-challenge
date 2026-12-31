"""Light detachable versions of the parlor fittings for settled wagers."""

from carrier import Cabinet
from reels import PEARL, RUBY, RADIUS, bezel, die, pearl, reel, wheel


def subject():
    c = Cabinet(1891, "promenade")
    # Wrap the rolling parts in broad sources. These are in object space,
    # so the brass must catch light at every angle of the roll.
    for side in (-1, 1):
        for x in (-18, 18):
            c.lights.append((x, 32, side * 33, 0.83, 0.64, 0.38, 115))
            c.lights.append((x, -18, side * 28, 0.66, 0.69, 0.75, 89))
    return c


if __name__ == "__main__":
    frame = subject()
    bezel(frame, close_up=True)
    frame.write("play-bezel")

    drum = subject()
    reel(drum, lambda u, h, d: (u, h - 52, 6 - RADIUS - d), -1, 0, full=True)
    drum.write("play-reel")

    rotor = subject()
    wheel(rotor, 0, 0, spinning=True)
    rotor.write("play-wheel")

    ball = subject()
    pearl(ball, 0, 17.75)
    ball.write("play-pearl")

    for name, base, spot in (("ivory", PEARL, RUBY), ("ruby", RUBY, PEARL)):
        cube = subject()
        die(cube, 0, 0, 0, base, spot, (3, 1, 5), rolling=True)
        cube.write("play-" + name)
