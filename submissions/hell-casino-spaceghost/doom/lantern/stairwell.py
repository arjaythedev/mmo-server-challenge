"""The two ends of MAP01 touch in the optical model of the stairwell."""
import math


def floor_height(d):
    """Distance from the crest, in the joined coordinate frame."""
    return -8 * min(5, max(0, (d - 96) // 32))


def side_lamps():
    for x in (-211, 211):
        for bay in range(6):
            yield x, 90, -48-96*bay
        for bay in range(3):
            yield x, 70, 47+192*bay


def chandeliers():
    for z in (-144, -336, -528):
        yield z, [(30*math.sin(a), 135, z+30*math.cos(a))
                  for a in (j*math.pi/4 for j in range(8))]


def lamps():
    for pos in side_lamps():
        yield pos
    for _, cluster in chandeliers():
        yield from cluster


def stage(quad, luminous, wood, metal, brass):
    """Trace the joined galleries as a single pavilion beyond the card rooms.

    The keel remains parallel to the MAP01 Y axis. No wall separates the
    two landings. Their common light field crosses the seam with the eye.
    """
    u = 16200
    for sign in (-1, 1):
        floor = wood if sign < 0 else (.12,.25,.23,.63,0,0,0,.1)
        for d in range(0, 576, 32):
            h = floor_height(d+16)
            lo, hi = sorted((sign*d, sign*(d+32)))
            quad(floor, (u-224,h,lo), (u+224,h,hi), (0,1,0))
            if d and floor_height(d-16) > h:
                z = sign*d
                quad(floor, (u-224,h,z), (u+224,h+8,z), (0,0,sign))
        x = u+223*sign
        quad(wood, (x,-40,-576), (x,128,0), (-sign,0,0))
        # Open windows between the ribs on the moon deck.
        x = u+217*sign
        for z in range(0, 577, 96):
            quad(metal, (x,-40,z-5), (x,132,z+5), (-sign,0,0))
        for h in (10,36,116):
            quad(metal, (x,h-1.5,0), (x,h+1.5,576), (-sign,0,0))
    # Stair-step the elliptical barrel and the two curves of the stained
    # fanlight for the axis-aligned shadow panels used by Glassworks.
    def arch(x):
        return math.sqrt(max(0, 1-(x/220)**2))

    for i in range(20):
        x = i*22-220
        h = 128+51*arch(x+11)
        for z, material in ((-576, wood), (0, metal)):
            quad(material, (u+x,h,z), (u+x+22,h,z+576), (0,-1,0))
        if i:
            prev = 128+51*arch(x-11)
            low, high = sorted((prev,h))
            quad(brass, (u+x,low,-576), (u+x,high,576), (1 if x < 0 else -1,0,0))
        low, high = 60+63*arch(x+11), 127+49*arch(x+11)
        # Ruby and green glass glow above the brass sight rail.
        light = (.85,.40,.14) if abs(x+11)<110 else (.18,.52,.32)
        for sign in (-1, 1):
            quad((.2,.16,.07,.3,*light,0), (u+x,low,sign), (u+x+22,high,sign), (0,0,sign))
    for x,h,z in lamps():
        tint = (.52,1.52,2.10) if z > 0 else (2.65,1.60,.82)
        luminous(u+x,h,z,*tint,5)
    samples = [(u+x,floor_height(abs(z))+lift,z) for z in range(-528,529,96)
               for x in (-168,-84,0,84,168) for lift in (27,103)]
    samples.extend((u+x,lift,0) for x in (-168,-84,0,84,168) for lift in (27,103))
    return (u,0,0), samples
