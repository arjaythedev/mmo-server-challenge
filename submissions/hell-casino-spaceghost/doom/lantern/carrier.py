"""A brass chip carrier riding on rails above the cashier platform."""
import math

from carve import Cloud, BRASS, CREAM, GILT, IRON, curve, circlet, hurricane, shade, yaw
import optics

GREEN = (7, 56, 52)
RED = (164, 33, 30)
EBONY = (48, 23, 21)
IVORY = (255, 241, 183)
# Single-line sign painter's alphabet in an eight by ten box.
CHIPS = [
    [[(7,8), (6,9.5), (4,10), (2,9.5), (.4,7.5), (0,5),
      (.4,2.5), (2,.5), (4,0), (6,.5), (7,2)], [(7,6.8),(7,10)]],
    [[(0,0),(0,10)], [(7,0),(7,10)], [(0,5),(7,5)]],
    [[(3.5,0),(3.5,10)], [(1,0),(6,0)], [(1,10),(6,10)]],
    [[(0,0),(0,10),(4.8,10),(6.5,9),(7,7.4),(6.5,5.8),(5,4.8),(0,4.8)]],
    [[(7,8), (6,9.5),(3.5,10),(1,9.5),(0,8),(0,7),(1.4,5.8),
      (5.5,4.2),(7,3),(7,1.9),(6,.5),(3.5,0),(1,.5),(0,2)]],
]


class Cabinet(Cloud):
    """At arm's length the ends of the flutes need a much finer pitch."""

    def rod(self, a, b, radius, color, material=None, normal=None, alpha=.98, *, pitch=None):
        pitch = min(pitch or 4, .46 if math.dist(a, b) < 6 else 1.68)
        super().rod(a, b, radius, color, material, normal, alpha, pitch=pitch)

    def tube(self, a, b, radius, color, material, sides=12):
        super().tube(a, b, radius, color, material, max(sides, math.ceil(19*radius)))


def turning(c, x, profile, color, material, z=0):
    """Turn the bell and each foot on a lathe. Sample rings along the
    profile, with a distinct normal and tangent for every curved surface.
    """
    for (h,r),(end,s) in zip(profile,profile[1:]):
        dh, dr = end-h, s-r
        length = math.hypot(dh,dr)
        steps = math.ceil(length/.35)
        for j in range(steps):
            t = (j+.5)/steps
            radius = r+t*dr
            sides = max(8,math.ceil(math.tau*radius/.38))
            for i in range(sides):
                a = math.tau*(i + .5*(j%2))/sides
                u,v = math.cos(a),math.sin(a)
                normal = (dh*u/length,-dr/length,dh*v/length)
                dye = shade(color,.79+.27*normal[1]+.11*u)
                c.dot((x+radius*u,h+t*dh,z+radius*v),(.19,.19,3.8*radius/sides),
                      dye,quat=yaw(a),material=material,normal=normal)


def linework(c, path, side, depth, width, tint, material):
    """Fine parallel strokes keep the enamel sharp on both faces."""
    lanes = math.ceil(width/.24)
    step = width / lanes
    for (x,h),(u,v) in zip(path,path[1:]):
        span = math.hypot(u-x,v-h)
        for k in range(lanes):
            offset = (step*(k+.5)-width/2)/span
            dx,dy = offset*(h-v),offset*(u-x)
            # Extend the inner strokes to seal the corners of each letter.
            over = .28*width/span
            ax,ay = over*(u-x),over*(v-h)
            c.rod((x+dx-ax,h+dy-ay,depth*side), (u+dx+ax,v+dy+ay,depth*side),
                  .66*step,tint,material,(0,0,side),pitch=.37)


def face(c, side):
    """Double-sided enamel sign with relief lettering, nailheads and pin lights."""
    n = (0, 0, side)
    c.tile((-42,85,14*side), (84,0,0), (0,19,0), .54, GREEN, optics.ENAMEL, n)
    for h in (85,104):
        c.tube((-43,h,14*side),(43,h,14*side),1.03,GILT,optics.GOLD,10)
        y = h + (1.82 if h == 85 else -1.82)
        c.rod((-42,y,14.47*side),(42,y,14.47*side),.20,GILT,optics.GOLD,n,pitch=2)
        for x in range(-38,39,4):
            c.dot((x,h,15.15*side),(.38,.38,.28),IVORY,material=optics.LIGHT)
            c.dot((x,h,15.52*side),(1,1,.83),GILT,.22,material=optics.LIGHT)
    for col, letter in enumerate(CHIPS):
        for stroke in letter:
            line = [((25.5-11*col-u)*side,89.5+v) for u,v in stroke]
            linework(c,line,side,14.51,2.38,(55,22,11),optics.WALNUT)
            linework(c,line,side,14.79,1.93,GILT,optics.GOLD)
            linework(c,line,side,15.11,1.03,IVORY,optics.LIGHT)
    for x in (-34.5,34.5):
        points = [(x+u,94.5+v) for u,v in ((-4,0),(0,5.6),(4,0),(0,-5.6),(-4,0))]
        linework(c,points,side,14.57,1.23,GILT,optics.GOLD)
        for i in range(-17,18):
            v = i*.28
            reach = (5.1-abs(v))*.71
            tint = shade(RED, .98 if i<0 else 1.1)
            c.rod((x-reach,94.5+v,14.66*side),(x+reach,94.5+v,14.66*side),
                  .18,tint,optics.LACQUER,n,pitch=.33)
        for u,v in points[:-1]:
            c.dot((u,v,14.64*side),(.52,.52,.27),GILT,material=optics.GOLD,normal=n)
        for a in points[:-1]:
            c.rod((x,94.5,15.42*side),(*a,14.81*side),.09,
                  (232,82,51),optics.ENAMEL,n,pitch=.55)
        c.dot((x-.58,95.66,15.37*side),(.31,.52,.18),CREAM,material=optics.LIGHT)


def pulley(c, x, z):
    side = 1 if z > 0 else -1
    n = (0,0,side)
    c.tube((x,105,z),(x,117,z),1.12,BRASS,optics.GOLD)
    z += 1.6*side
    for r, w, tint in ((6.6,.32,IRON),(5.85,.24,GILT),(1.4,.40,GILT)):
        curve(c, [(x+r*math.cos(i*math.tau/32),115+r*math.sin(i*math.tau/32),z)
                  for i in range(33)],w,tint, optics.IRON if tint==IRON else optics.GOLD,n)
    for i in range(8):
        a = math.pi*i/4
        path = [(x,115),(x+5.71*math.cos(a),115+5.71*math.sin(a))]
        linework(c,path,side,abs(z),.73,GILT,optics.GOLD)
    c.dot((x,115,z+side),(.63,.63,.47),IRON,material=optics.IRON,normal=n)
    c.dot((x,115,z+1.42*side),(.38,.38,.23),GILT,material=optics.GOLD,normal=n)


def chip(c, x, h, z, color):
    for i in range(32):
        a = math.tau*i/32
        u,v = math.cos(a),math.sin(a)
        tint = CREAM if i%8 < 2 else color
        c.dot((x+2.32*u,h,z+2.32*v),(.15,.276,.289),tint,
              quat=yaw(a),material=optics.LACQUER,normal=(u,0,v))
    c.dot((x,h+.05,z),(1.91,.31,1.91),color,material=optics.LACQUER)
    c.dot((x,h+.32,z),(.54,.09,.54),GILT,material=optics.GOLD)


def frame(c):
    """Two floor standards carry the tracks, leaving the aisle open."""
    for side in (-1, 1):
        x = side*63
        c.foot(x,0,0,9.2,7.8)
        c.tube((x,8,0),(x,115,0),2.3,BRASS,optics.GOLD)
        for i in range(8):
            a = math.pi*i/4
            u,v = x+2.46*math.cos(a), 2.46*math.sin(a)
            c.rod((u,13,v),(u,96,v),.32,GILT,optics.GOLD,(math.cos(a),0,math.sin(a)))
        turning(c,x,[(0,7.41),(.4,7.95),(2.4,7.95),(2.7,6.5),(4,6.5)],IRON,optics.IRON)
        turning(c,x,[(3.6,6.78),(4,7.17),(4.5,7.17),(4.8,6.3),(6,5.8),
                     (7,4.59),(8,3.62),(11,3.48),(12,4.65),(13,4.65),(14,3.18),
                     (15,3.18),(16,2.4)],BRASS,optics.GOLD)
        for h,r in [(.8,8.06),(2.2,8.06),(3.1,6.6),(6.4,5.4),(11,3.74),(12.78,4.9),(14.9,3.2)]:
            circlet(c,x,h,0,r,r,.16,GILT,count=88)
        for lo, hi, r, tint in [(93,98,3.6,BRASS),(95,97,4.2,GILT),
                                (106,110,4.3,IRON),(111,112,4.6,GILT)]:
            c.tube((x,lo,0),(x,hi,0),r,tint,optics.GOLD,24)
            circlet(c,x,hi,0,r,r,.64,GILT,count=24)
        turning(c,x,[(112,3.2),(113,3.4),(114,2.6),(115,2.6)],GILT,optics.GOLD)
        turning(c,x,[(114,2.4),(116,3.54),(117,3.7),(118,3.48),(120,2.31),
                     (121,.97)],RED,optics.LACQUER)
        turning(c,x,[(120,1.1),(121,1.82),(122.3,1.2),(123,0)],GILT,optics.GOLD)
        c.tube((x,108,-15),(x,108,15),1.4,GILT,optics.GOLD)
        for end in (-1,1):
            c.tube((x,97,0),(x,108,14*end),.76,GILT,optics.GOLD)
        # Rails support the four spoked pulley wheels.
        c.tube((-66,107,13*side),(66,107,13*side),1.55,IRON,optics.IRON)
        c.tube((-66,108.2,13*side),(66,108.2,13*side),.51,GILT,optics.GOLD,8)
        for x in (-62,62):
            c.dot((x,110,13*side),(1.54,2.55,1.54),BRASS)


def carriage():
    c = Cabinet(1878,probe="promenade")
    frame(c)
    # The undercarriage can be seen from the centre of the crowd.
    c.tile((-42,74,-15),(84,0,0),(0,0,30),1.1,EBONY,optics.LACQUER,(0,-1,0))
    c.tile((-42,104,-14),(84,0,0),(0,0,28),1.8,RED,optics.VELVET)
    for side in (-1,1):
        face(c,side)
        c.tile((-42,74,15*side),(84,0,0),(0,10,0),1,EBONY,optics.WALNUT,(0,0,side))
        c.tile((42*side,74,-14),(0,0,28),(0,30,0),1.1,GREEN,optics.ENAMEL,(side,0,0))
        c.tube((42*side,74,-15),(42*side,74,15),1.18,GILT,optics.GOLD)
        c.tube((42*side,105,-15),(42*side,105,15),1.08,GILT,optics.GOLD)
        c.tube((-42,74,15*side),(42,74,15*side),1.1,GILT,optics.GOLD)
        for end in (-1,1):
            c.tube((42*side,74,14*end),(42*side,105,14*end),1.18,GILT,optics.GOLD)
            pulley(c,26*side,12*end)
        # Bank of thirteen stacks in an open brass till.
        for col in range(-6,7):
            x = col*6.3
            color = (RED,(27,104,101),CREAM,(32,54,98))[col%4]
            for j in range(c.rng.randint(5,10)):
                chip(c,x,75.9+j*.86,18*side,color)
        c.tile((-42,75,min(14*side,22*side)),(84,0,0),(0,0,8),1.2,BRASS,optics.GOLD,(0,-1,0))
        c.tube((-42,75,22*side),(42,75,22*side),.71,GILT,optics.GOLD)
        for x in (-42,42):
            c.tube((x,75,14*side),(x,75,22*side),.73,GILT,optics.GOLD)
        c.tube((42*side,98,0),(51*side,98,0),.71,GILT,optics.GOLD)
        c.lights.append((51*side,86,0,1.16,.65,.38,112))
        hurricane(c,51*side,86,0)
    # Backlit star on the underside and the brass service bell.
    for x in (-25,0,25):
        for r in (11,9.5,4.8):
            circlet(c,x,73.37,0,r,r,.3,GILT,count=52)
        path = []
        for i in range(25):
            a = math.tau*i/24
            r = 4 if i%2 else 9
            path.append((x+math.cos(a)*r,73.1,math.sin(a)*r))
        curve(c,path,.38,CREAM,optics.LIGHT)
        c.dot((x,72.6,0),(4.22,.59,4.22),IVORY,material=optics.LIGHT)
        c.dot((x,72,0),(9,3,9),GILT,.27,material=optics.LIGHT)
    turning(c,0,[(66.3,5.42),(66.88,5.57),(67.37,5),(68,4),(69,3.58),
                 (71,3.11),(72,1.95),(72.4,.88),(74,.88)],BRASS,optics.GOLD)
    for h,r in ((66.45,5.64),(68,4.12),(71,3.18)):
        circlet(c,0,h,0,r,r,.15,GILT)
    turning(c,0,[(64.8,0),(65.38,.81),(66.2,1.08),(67,.93),(68,.36)],IRON,optics.IRON)
    return c


if __name__ == "__main__":
    carriage().write("chip-cart")
