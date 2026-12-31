"""Carve a second packet on the other side of the channel.

East runs from the stern to the bow. Heights here start at the water,
136 units below the joint crest of the two landings.
"""
import math
from pathlib import Path
import struct
import subprocess
import tempfile

import optics
from channel import DECKS, LIGHTS, STACKS, pos, sheer, taper

BLUE = (28,41,54)
SLATE = (57,76,86)
RED = (124,37,26)
CREAM = (194,159,108)
PAINT = (241,215,157)
GOLD = (237,163,61)
BROWN = (99,61,36)
IRON = (23,25,30)
WHITE = (255,241,187)
AMBER = (255,166,64)


def shade(rgb, gain):
    return tuple(gain*u for u in rgb)


class Steamer:
    def __init__(self, cloud):
        self.c = cloud

    def point(self,p,axes,tint,opacity=.98,material=None):
        self.c.dot(pos(*p),axes,tint,opacity,material=material,normal=(0,0,-1))

    def line(self,a,b,w,color,material=None,pitch=5,normal=(0,0,-1)):
        self.c.rod(pos(*a),pos(*b),w,color,material,normal,pitch=pitch)

    def curve(self,pts,w,tint,material=None):
        for a,b in zip(pts,pts[1:]):
            self.line(a,b,w,tint,material)

    def strip(self,x1,x2,h,z,w,tint):
        pts=[(x,h+sheer(x),z+taper(x)) for x in range(x1,x2,21)]
        self.curve(pts+[(x2,h+sheer(x2),z+taper(x2))],w,tint)

    def lamp(self,x,h,z,scale):
        self.c.lights.append((*pos(x,h,z-12),*shade(optics.WARM,1.72*scale),108+56*scale))
        self.point((x,h,z),(5*scale,9*scale,4*scale),WHITE,material=optics.LIGHT)
        self.point((x,h,z-1),(13*scale,17*scale,7*scale),AMBER,.48,optics.LIGHT)
        self.point((x,h,z-2),(27*scale,24*scale,16*scale),AMBER,.085,optics.LIGHT)

    def hull(self):
        for row in range(11):
            h = 3+row*6
            length = 1000+row*9
            for x in range(-length,length+1,6):
                y = h+sheer(x)*min(1,h/26)
                k = self.c.rng.uniform(.78,1.09)
                tint = RED if row < 3 else BLUE if row in (3,8) else SLATE
                self.point((x,y,24-h*.28+taper(x)),(4.6,4.9,1.62),shade(tint,k))
        for h,radius,color in ((16,2,IRON),(23,1.5,BROWN),(44,2.3,BLUE),(53,1.23,GOLD),
                               (62,6,BLUE),(67,3,CREAM),(72,1.6,PAINT)):
            self.strip(-1082,1090,h,-3,radius,color)
        for x in range(-949,972,48):
            y,z = 35+sheer(x),taper(x)
            self.point((x,y,z-4),(4.4,4.4,2.1),BROWN)
            self.point((x,y,z-7),(3.3,3.3,1.7),IRON)
            if self.c.rng.random() < .36:
                self.point((x,y,z-8),(2.6,2.6,1.2),GOLD,material=optics.LIGHT)
        for side in (-1,1):
            x = 1080*side
            z = taper(x)
            self.line((x,70+sheer(x),z),(x+side*36,70+sheer(x),z+114),4.3,PAINT)
            self.line((x,70+sheer(x),z),(x-side*76,2,z+52),4.7,BROWN)
            self.lamp(x,87+sheer(x),z,1.15)

    def cabin(self, deck):
        # Recess each window beneath the promenade roof. The four layers
        # are the panelled wall, hot glass, carved arch and iron balcony.
        first,n,rise,pitch,depth,height = DECKS[deck]
        last = first+n*pitch
        for i in range(n):
            x0 = first+i*pitch
            x = x0+pitch//2
            h,z = rise+sheer(x),taper(x)+depth

            def here(u,v,d=0):
                return (x+u,h+v,z+d)

            def mullion(u,v,b,t,w,d,colour,material=optics.GOLD):
                self.line(here(u,v,d),here(b,t,d),w,colour,material)

            status = LIGHTS[deck][i]
            light = {"2":(255,187,89), "1":(245,92,41), "0":(33,59,81)}[status]
            for dx in range(3,pitch,6):
                xx = x0+dx
                for y in range(3,height,6):
                    frame = y<12 or y>height-12 or abs(xx-x)>pitch*.4
                    rgb = SLATE if frame else BROWN
                    self.point((xx,h+y,depth+62+taper(xx)),(4.46,4.3,3.4),
                               shade(rgb,self.c.rng.uniform(.74,1.09)))
            # Narrow panes with a hotter filament at the centre, shade
            # over the lintel, drawn drapes on either side and a sill.
            mid = height*.5
            half = .13*pitch
            for side in (-1,1):
                u = side*pitch*.18
                for row in range(10):
                    v = height*(.20+.055*row)
                    for col in range(-2,3):
                        k = (1.13-.043*row)*(1-.068*abs(col))
                        if status == "0":
                            k = .5+.54*row/10+.34*(col==1)
                        self.point(here(u+col*half*.39,v,51),
                                   (half*.27,.041*height,1.3),shade(light,k),material=optics.LIGHT)
                    if status == "1":
                        self.point(here(u+side*half*.63,v,48),(2+row*.2,.038*height,1.31),RED,
                                   material=optics.VELVET)
                for j in (-1,1):
                    a = u+half*j
                    mullion(a,height*.18,a,height*.75,1.43,46,CREAM)
                for y in (.2,.52,.74):
                    mullion(u-half,y*height,u+half,y*height,1.12,45,CREAM)
                mullion(u,.21*height,u,.73*height,.83,45,BROWN,optics.OAK)
                if status=="2":
                    self.point(here(u-side*3,.31*height,48), (3,7,1.6), WHITE, .79, optics.LIGHT)
            if status!="0":
                # A low table lamp colours the underside of the next
                # balcony. The recessed panelling also catches the spill.
                self.lamp(x,h+height*.46,z+43,.49 if status=="2" else .33)
                self.point(here(0,mid,46),(19,21,11),AMBER,.18,optics.LIGHT)
            for u in range(4,pitch,7):
                xx = x0+u
                self.line((xx,h,z),(xx,h+25,z),1,CREAM)
                self.point((xx,h+14,z), (2.23,3.1,1.87), PAINT)
            for r,y,dye in ((3,0,SLATE),(1.81,5,CREAM),(1.43,22,GOLD),(1.46,27,PAINT)):
                self.line((x0,h+y,z),(x0+pitch,h+y,z),r,dye)
            for b in (0,5):
                self.curve([here((.5*pitch-b)*math.cos(j*math.pi/20),
                                 height-28+(20-b)*math.sin(j*math.pi/20),2)
                            for j in range(21)],1.16 if b else 1.86,GOLD if b else PAINT)
            for j in range(1,10):
                a=j*math.pi/10
                self.point(here((.5*pitch-2.5)*math.cos(a),height-28+17.5*math.sin(a)),
                           (1.93,2.4,1.2),CREAM)
            for j in range(11):
                self.point(here((j-5)*pitch/11,height-5), (2.4,2.4,1.2),CREAM)
            self.line((x0,h,z-3),(x0,h+height,z-3),2.91,CREAM,optics.OAK)
            self.line((x0+1,h,z-6),(x0+1,h+height,z-6),1.12,PAINT)
            for y in (0,9,height-13,height-6):
                self.point((x0,h+y,z-4),(4.71,2.7,5),GOLD)
            if i%3 == 1:
                self.lamp(x0,h+height-17,z-8,.78)
        self.line((last,rise+sheer(last),taper(last)+depth),
                  (last,rise+height+sheer(last),taper(last)+depth),3.1,PAINT)
        for y,r,dye in ((-4,5,BLUE),(1,3.2,PAINT),(4,2,GOLD),(8,2,BLUE)):
            self.strip(first-12,last+12,rise+height+y,depth-9,r,dye)
        for x in (first,last):
            z = depth+taper(x)
            y = rise+height+sheer(x)
            self.line((x,y,z-9),(x,y,z+154),4.61,PAINT)
            self.line((x,y,z),(x,y-height,z),3.7,CREAM)

    def wheel(self):
        x0,y0 = -260,57
        def at(a,r,z):
            return (x0+r*math.cos(a),y0+r*math.sin(a),z)
        for x in range(x0-234,x0+235,6):
            for h in range(8,69,6):
                self.point((x,h,-43),(4.55,4.6,3),RED if h<29 else SLATE)
        for radius in range(5,230,5):
            n = max(6, round(math.pi*radius/5))
            for j in range(n+1):
                a=j*math.pi/n
                f = .54+.24*math.cos(a*32)+.28*radius/229
                self.point(at(a,radius,-82),(3.8,3.8,1.88),shade(RED,f))
        for j in range(17):
            a = math.pi*j/16
            self.line(at(a,37,-92),at(a,212,-92),4.1,GOLD,optics.GOLD)
            self.line(at(a,36,-98),at(a,212,-98),1.45,WHITE)
            self.point(at(a,194,-100),(5,5,3),GOLD)
            if j%2:
                self.lamp(*at(a,194,-105),.62)
            else:
                self.point(at(a,194,-104),(2,2,1.2),PAINT,material=optics.LIGHT)
        for r,w,dye in ((224,10,BLUE),(231,3,GOLD),(222,3.35,CREAM),(212,5.6,PAINT),
                        (205,2.5,GOLD),(188,1.3,AMBER),(61,4,GOLD)):
            self.curve([at(math.pi*j/158,r,-105) for j in range(159)],w,dye)
        for j in range(48):
            a = math.pi*(j+.5)/48
            self.point(at(a,216,-112),(2.47,2.47,2),GOLD)
        for h,thickness,dye in ((28,4,RED),(39,8,BLUE),(52,5,CREAM),(60,2,GOLD)):
            self.line((x0-232,h,-111),(x0+232,h,-111),thickness,dye)
        # Raised compass rose in a band of enamel over the axle.
        for r in range(1,51,3):
            n = round(math.tau*r/3)
            for j in range(n):
                a = j*math.tau/n
                self.point(at(a,r,-116),(2.37,2.37,1.84),BLUE,material=optics.LACQUER)
        for r,w,dye in ((48,3.3,GOLD),(41,1.42,CREAM),(13,2.54,GOLD)):
            self.curve([at(math.tau*j/83,r,-122) for j in range(84)],w,dye)
        for j in range(8):
            a = math.pi*j/4
            tip = at(a,27 if j%2 else 39,-124)
            for sign in (-1,1):
                self.line(at(a+sign*.43,11,-124),tip,1.63,GOLD if sign < 0 else WHITE)
        self.point(at(0,0,-124),(10,10,5),GOLD)
        self.lamp(*at(0,0,-131),.63)
        for sign in (-1,1):
            self.lamp(x0+sign*228,67,-118,1.2)
        for i in range(17):
            a = math.pi*i/16
            self.line(at(a,223,-72),at(a,223,22),3.2,BROWN)

        self.nameboard(x0,y0)

    def nameboard(self, x0, y0):
        # Enamel and raised brass on the stationary paddle box. Measure the
        # lettering along an arc, then bend the serifs around the moulding.
        def face(u,v,z):
            angle = u/154
            return (x0+(154+v)*math.sin(angle),y0+(154+v)*math.cos(angle),z)

        def band(a,b,v,z,w,c,material=None):
            self.curve([face(a+(b-a)*j/64,v,z) for j in range(65)],w,c,material)

        for v in range(-29,31,4):
            band(-129,129,v,-122,3.9,(10,23,39),optics.VELVET)
        for sign in (-1,1):
            self.line(face(sign*128,-29,-128),face(sign*128,29,-128),2.8,GOLD)
            band(-129,129,sign*31,-128,2.75,GOLD)
            band(-129,129,sign*29,-132,1.15,WHITE)
            band(-127,127,sign*25,-131,.84,CREAM)
            for i in range(4):
                a = math.pi*i/4
                w = 5 if i%2 else 10
                self.line(face(sign*113-w*math.cos(a),-w*math.sin(a),-132),
                          face(sign*113+w*math.cos(a), w*math.sin(a),-132),1.28,GOLD)
            self.point(face(sign*113,0,-134),(2.37,2.42,2),WHITE,material=optics.LIGHT)

        for slot,letter in enumerate("BELLE"):
            def stroke(path,w=1.9):
                start = (slot-2)*41
                for z,dy,thickness,c,m in [
                    (-128,-1.5,w+1.3,(85,41,20),optics.ENAMEL),
                    (-131,0,w,GOLD,optics.GOLD),(-133,.65,.94,WHITE,optics.LIGHT),
                ]:
                    self.curve([face(start+u,v+dy,z) for u,v in path],thickness,c,m)
            stroke([(-11,-18),(-11,18)],2.84)
            stroke([(-16,18),(-6,18)],1.5)
            stroke([(-16,-18),(-6,-18)],1.5)
            if letter == "B":
                stroke([(-11,18),(6,18),(11,16),(14,10),(12,5),(7,1),(-11,1)])
                stroke([(5,1),(12,-2),(15,-8),(13,-14),(8,-18),(-11,-18)])
            else:
                stroke([(-12,-18),(13,-18),(15,-10)])
                if letter == "E":
                    stroke([(-12,18),(13,18),(14,11)])
                    stroke([(-11,1),(7,1)])
                    stroke([(7,-3),(7,5)],1.36)

    def upper(self):
        for x in (-84, 126, 336):
            for leg in (-1,1):
                self.line((x,308,92),(x+leg*90,410,160),4.2,CREAM)
            self.line((x-101,404,160),(x+101,404,160),5.4,SLATE)
        self.cabin(3)
        self.cabin(4)
        self.line((95,488,100),(304,488,100),4,GOLD)
        self.line((200,489,151),(200,567,151),2.9,BROWN)
        self.lamp(200,565,151,.84)
        for i in range(24):
            # A pennant high over the wheelhouse.
            self.point((195-4*i,546+5*math.sin(i*.42)+i*.45,151), (3.2,17-.61*i,3),
                       RED if i>3 else GOLD)
        for x in (-942,-570,649,945):
            h=381 if x < 700 else 287
            z=105+taper(x)
            self.line((x,91,z),(x,h,z),3.5,SLATE)
            self.line((x+1,91,z-5),(x+1,h,z-5),.81,CREAM)
            self.line((x-16,h-12,z),(x+16,h-12,z),1.4,GOLD)
            self.lamp(x,h,z,.9)
        for a,b,h,j in ((-942,-570,365,370),(-570,200,370,522),(200,649,520,366),
                        (649,945,366,276),(945,1070,277,132)):
            def at(t):
                return (a+(b-a)*t, h+(j-h)*t-167*t*(1-t), 115+taper(a+(b-a)*t))
            self.curve([at(k/36) for k in range(37)],1.34,BLUE)
            for k in range(max(1,(b-a)//34)):
                t=k/max(1,(b-a)//34)
                self.point(at(t),(2.26,2.42,1.4),WHITE if k%3 else AMBER,material=optics.LIGHT)

    def stacks(self):
        # Round iron flues, rolled lips, pierced coronets and smoke.
        for x,z in STACKS:
            top=640
            def at(a,h,r):
                return (x+r*math.sin(a),h,z-r*math.cos(a))
            for i in range(40):
                a=i*math.tau/40
                tint = shade(SLATE,.56+.25*math.sin(a)+.23*math.sin(3*a)**4)
                self.line(at(a,340,38),at(a,top,38),4.5,tint,optics.IRON,
                          normal=(math.sin(a),0,-math.cos(a)))
                self.line(at(a,top-21,38),at(a,top+13,52),5.8,IRON)
                if i%2==0:
                    self.line(at(a,top,48),at(a,top+36,58),2.72,BROWN)
                    self.line(at(a,top,48),at(a,top+37,59),1.13,CREAM)
                    self.point(at(a,top+38,60),(2.4,3.61,2.4),GOLD)
            for h,r,w,c in ((350,41,4,IRON),(365,41,1.64,BROWN),(492,39,2.9,IRON),
                            (603,41,4.6,BLUE),(616,42,5,RED),(624,43,2,GOLD),
                            (653,53,3.8,BROWN),(657,54,1.4,GOLD)):
                self.curve([at(i*math.tau/40,h,r) for i in range(41)],w,c)
            self.line((x,558,z),(x-195,338,2),.98,SLATE)
            self.line((x,558,z),(x+125,255,23),.98,SLATE)
            for i in range(130):
                t = i/129
                radius = 23+102*t
                u = x-t**1.72*1018 + radius*self.c.rng.uniform(-.4,.4)
                h = top+27+335*t**.72+31*math.sin(11*t)+self.c.rng.uniform(-.32,.32)*radius
                tint = (42,46,50) if i%3 else (83,88,91)
                self.point((u,h,z+136*t), (radius*1.5,radius*.74,radius*.8),tint,.15*(1-t)**1.6,optics.LIGHT)

    def wash(self):
        # A narrow interrupted foam line follows the underside of the hull.
        for x in range(-1096,1128,7):
            if self.c.rng.random() < .26:
                continue
            for _ in range(2):
                self.point((x,self.c.rng.uniform(-2,2),taper(x)-self.c.rng.uniform(13,42)),
                           (self.c.rng.uniform(3,14),.98,3),PAINT,self.c.rng.uniform(.05,.45),optics.LIGHT)


def packet(cloud):
    boat = Steamer(cloud)
    boat.hull()
    for deck in range(3):
        boat.cabin(deck)
    boat.wheel()
    boat.upper()
    boat.stacks()
    boat.wash()


# Signed offsets from the waterline in channel.pos. See mooring.js.
PLANES = (-91, 15, 78, 181)


def reflection(cloud, dc, harmonics):
    """Sort the ship into four depth slices, then project each in Blood."""
    count = len(cloud.alphas)
    if len(dc) != count*3 or len(harmonics) != count*72:
        raise ValueError("Missing packet colours or harmonics")
    distances = [1816-.064*55+offset for offset in PLANES]
    groups = [[] for _ in distances]
    for i in range(count):
        # Decode the same quantized positions and axes that reach the GPU.
        x,h,z = (int.from_bytes(cloud.positions[k:k+3],"little",signed=True)/64
                 for k in range(i*9,i*9+9,3))
        depth = -z - .064*x
        index = min(range(len(groups)), key=lambda j: abs(depth-distances[j]))
        groups[index].append((z,i,x,h))

    data = bytearray(b"HWR\2")
    for distance, group in zip(distances, groups):
        data.extend(struct.pack("<fI",distance,len(group)))
        for z,i,x,h in sorted(group):  # -Z points north. Paint back to front.
            data.extend(struct.pack("<3f",x,h+136+177,z))
            data.extend(cloud.rotations[4*i:4*i+4])
            data.extend(cloud.scales[3*i:3*i+3])
            data.append(cloud.alphas[i])
            data.extend(dc[3*i:3*i+3])
            data.extend(harmonics[72*i:72*i+72])
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp)/"ellipsoids"
        dst = Path(tmp)/"reflection"
        src.write_bytes(data)
        subprocess.run([optics.BAKER, src, dst], check=True)
        if dst.stat().st_size != 2304*768*4*len(PLANES):
            raise ValueError("Missing packet reflections")
        # Mipmap generation reads RGB even at zero opacity. WebP may
        # overwrite those texels unless we request exact preservation.
        path = optics.OUT/"wake.webp"
        subprocess.run(["magick","-size",f"2304x{768*len(PLANES)}","-depth","8","rgba:"+str(dst),
                        "-strip","-define","webp:lossless=true","-define","webp:exact=true",path],
                       check=True)
        if subprocess.check_output(["magick",path,"-depth","8","rgba:-"]) != dst.read_bytes():
            raise ValueError("The water reflection must retain every premultiplied texel")
