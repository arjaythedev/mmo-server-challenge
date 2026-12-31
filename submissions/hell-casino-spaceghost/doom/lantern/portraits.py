"""The twelve miniature oils between the doors of the Portrait Gallery."""
import math
import subprocess

import optics
from carve import BRASS, GILT, CREAM, CEDAR, curve, shade

# A 100-unit bay per frame. Only the middle eight bays share a continuous wall.
# End gaps lead out to the gallery walk and the Furnace Club.
WALLS = (
    (-1632, 1, range(-2254, -1504, 100)),
    (-1632, 1, (-1196, -1084)),
    (-448, -1, (-2208, -1776)),
)
GROUNDS = ((30, 64, 67), (82, 46, 45), (39, 56, 81))
SIZE = 208
WIDTH = 164
HEIGHT = 208
PITCH = .425
RADIUS = WIDTH*PITCH/2
HALF = HEIGHT*PITCH/2
CENTER = 65


def canvas(c, sheet, who, point, normal):
    """Sample the same Blood-embroidered poses used for conversations. Preserve
    full detail along the silhouette and where light catches the costume.
    """
    x0 = who % 4 * SIZE + (SIZE-WIDTH)//2
    y0 = who // 4 * SIZE
    ground = GROUNDS[who % len(GROUNDS)]

    def sample(i,j):
        u = 2*(i+.5)/WIDTH-1
        v = 1-2*(j+.5)/HEIGHT
        r = u*u+v*v
        if r >= 1:
            return None
        off = ((j+y0)*4*SIZE+i+x0)*4
        alpha = sheet[off+3] / 255
        rim = 1-.39*r**6
        wash = 1.67-.77*r+.2*v-.22*u
        return tuple(round((sheet[off+k]*alpha + ground[k]*wash*(1-alpha))*rim) for k in range(3))

    def dab(i,j,color,span):
        u = (i+span*.5-WIDTH*.5)*PITCH
        v = (HEIGHT*.5-j-span*.5)*PITCH
        r = (u/RADIUS)**2+(v/HALF)**2
        width = span*PITCH*.67
        c.dot(point(u, v, 4.3+.62*(1-r)), (width,width,.092),
              shade(color,1.19), material=optics.LINEN, normal=normal)

    # Stand the canvas clear of the paneling at grazing angles. Back the
    # oil with a dark oval so highlights never shine through between daubs.
    for v in range(-44,45,3):
        for u in range(-35,36,3):
            if (u/RADIUS)**2+(v/HALF)**2 < 1:
                c.dot(point(u,v,2.5), (2.22,2.22,.3), (34,22,20), material=optics.OAK, normal=normal)

    for j in range(0,HEIGHT,2):
        for i in range(0,WIDTH,2):
            quad = [sample(i+k%2,j+k//2) for k in range(4)]
            if all(quad) and all(max(t)-min(t)<26 for t in zip(*quad)):
                dab(i,j,tuple(sum(t)/4 for t in zip(*quad)),2)
            else:
                for k,color in enumerate(quad):
                    if color is not None:
                        dab(i+k%2, j+k//2, color, 1)


def frame(c, point, normal):
    def oval(t, radius=0, relief=4):
        return point((RADIUS+radius)*math.cos(t), (HALF+radius)*math.sin(t), relief)
    for offset, depth, gauge, dye in (
            (6,1,2.43,CEDAR), (5.6,4,1.24,BRASS), (4,6,.58,GILT),
            (2,6,1.12,CEDAR), (1,6,.62,BRASS), (0,5.4,.54,GILT)):
        curve(c, [oval(i*math.tau/128,offset,depth) for i in range(129)],
              gauge, dye, optics.WALNUT if dye==CEDAR else optics.GOLD, normal)
    for i in range(88):
        t = i*math.tau/88
        c.dot(oval(t,2.5,7.3), (.82,.82,.71), CREAM, material=optics.SILVER, normal=normal)
        if i%2 == 0:
            c.rod(oval(t,5,4.4),oval(t+.038,7,4), .76, BRASS, optics.GOLD, normal)
    for side in (-1,1):
        c.rod(point(0,64,2),point(31*side,34,2),.49,BRASS)
        for x,y in ((16,50),(11,55),(6,55),(4,52),(8,50),(11,51)):
            c.dot(point(x*side,y,4), (1.87,1.74,1.35), BRASS)
        for j in range(8):
            t = j*math.pi/16
            c.rod(point(side*6,48,4), point(side*18*math.cos(t),48+12*math.sin(t),5),
                  .72, GILT, optics.GOLD, normal)
    c.dot(point(0,62,4), (2.8,2.8,2.8), BRASS)
    c.dot(point(0,53,6), (3.8,5.5,1.35), (38,138,124), material=optics.ENAMEL, normal=normal)
    # A short opaline picture lamp lights the canvas. Its brass hood is
    # supported by arms on either side, recessed into the dado.
    for s in (-1,1):
        curve(c, [point(s*11,66,1),point(s*11,69,7),point(s*11,69,16)], .79, BRASS)
    for v,d,r,color,mat in ((68,16,1.24,BRASS,optics.GOLD),(67,17,.61,GILT,optics.GOLD),
                            (66,16,.94,CREAM,optics.LIGHT)):
        c.rod(point(-16,v,d), point(16,v,d), r, color, mat)
    c.dot(point(0,64,16), (16,3,2.5), CREAM, .22, material=optics.LIGHT)


def gallery(c, ship):
    sheet = subprocess.check_output([
        "magick", str(optics.OUT/"portraits.webp"), "-filter", "Lanczos",
        "-resize", f"{4*SIZE}x{3*SIZE}", "-depth", "8", "rgba:-"])
    if len(sheet) != 4*12*SIZE**2:
        raise ValueError("Unexpected portrait sheet")
    index = 0
    for z, face, stations in WALLS:
        for x in stations:
            # No frame over an entrance, even at the widest molding.
            for u in range(x-45, x+46):
                assert (u//32,(z-face)//32) not in ship.grid
                assert ship.grid[u//32,(z+face)//32].height == 160
            def point(u, v, depth):
                return x-face*u, CENTER+v, z+face*depth

            normal = (0,0,face)
            canvas(c, sheet, index, point, normal)
            frame(c, point, normal)
            c.lights.append((*point(0,64,16), 1.72,1.14,.63,116))
            index += 1
    assert index == 12
