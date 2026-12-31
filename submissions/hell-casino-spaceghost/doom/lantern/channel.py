"""Deck plan of the packet moored across the channel.

East runs from the stern to the bow. Water is 136 units below the joint
crest of the landings. Positions include a small turn away from the pier.
"""
import math

# First post, number of bays, elevation, pitch, setback, storey height.
DECKS = (
    (-992, 24, 74, 79, 10, 91),
    (-931, 22, 168, 78, 12, 88),
    (-732, 18, 259, 76, 40, 82),
    (16, 5, 342, 63, 113, 85),
    (116, 4, 427, 42, 126, 53),
)
# The shipwright put the bright staterooms between unoccupied cabins
# and tables with the ruby curtains drawn. Read the same plan in both
# the ray-traced pavilion and the individually glazed splats.
LIGHTS = (
    "21020221" "12220120" "21201221",
    "02121020" "21102220" "120212",
    "22011220" "10220211" "02",
    "12022",
    "2202",
)
STACKS = ((410,78), (551,199))


def taper(x):
    return max(0,abs(x)-715)**2 / 635


def sheer(x):
    return 5+max(0,abs(x)-707)**2/5100


def pos(x,h,z=0):
    return (x+55, h-136, 1816+z+x*.064)


def stage(quad, luminous, wood, metal, brass, river):
    """Trace this ship separately, with the same moon and shore as the quay."""
    eyes = []

    def sample(x,h,z):
        eyes.append(tuple(round(v) for v in pos(x,h,z)))

    def panel(tint, x, h, z, w, height):
        u,v,d = pos(x,h,z)
        quad(tint, (u-w,v,d), (u+w,v+height,d), (0,0,-1))

    quad(river, (-3000,-136,-600), (3000,-136,4400), (0,1,0))
    for x in range(-1050,1051,100):
        z = taper(x)
        panel(metal, x, 0, z+10, 50, 72+sheer(x))
        sample(x,37,z-45)
    # Stacked balconies. Mask the spill under each overhang and behind
    # the uprights. The lit panes are two-sided area emitters.
    enamel = (.66,.54,.38,.52,0,0,0,0)
    for deck, (first,n,rise,pitch,depth,height) in enumerate(DECKS):
        for i in range(n):
            x = first+i*pitch+pitch//2
            h, z = rise+sheer(x), depth+taper(x)
            for y,s in ((0,1),(height,-1)):
                u,v,d = pos(x,h+y,z)
                quad(wood, (u-pitch/2,v,d-5), (u+pitch/2,v,d+155), (0,s,0))
            panel(wood,x,h,z+62,pitch/2,height)
            panel(enamel,x-pitch/2,h,z,3,height)
            panel(brass,x,h+21,z,pitch/2,5)
            lamp = LIGHTS[deck][i]
            if lamp != "0":
                rgb = (1.84,.79,.21) if lamp == "2" else (.85,.16,.06)
                for sign in (-1,1):
                    panel((0,0,0,.4,*rgb,0),x+sign*pitch*.18,h+height*.23,z+51,
                          pitch*.13,height*.5)
            if i%3 == 1:
                luminous(*pos(x-pitch/2,h+height-17,z-8),1,.61,.3,5)
            sample(x,h+height*.51,z+22)
    # Paddle box, funnel jackets, and their brass bands.
    for x in range(-480,-39,20):
        y = 57+math.sqrt(230**2-(x+260)**2)
        panel(wood,x,0,-82,10,y)
        panel(brass,x,y-18,-98,10,17)
    for sign in (-1,1):
        luminous(*pos(-260+sign*228,67,-118),1,.5,.17,9)
    for h in (71,149,223):
        for x in (-448,-354,-260,-166,-72):
            sample(x,h,-147)
    for x,z in STACKS:
        panel(metal,x,341,z-38,38,285)
        panel(brass,x,618,z-43,46,16)
        for h in (374,488,597,655):
            for s in (-1,1):
                sample(x+s*36,h,z-75)
    return {"packet": ((0,0,0), eyes)}
