"""Fittings for the public rooms of MAP01, in east, height, north order."""
import math
import random

import optics
from carve import (BRASS, GILT, CREAM, CEDAR, VELVET, JADE, IRON, PEWTER, GLASS,
                   circlet, curve, lamp, medallion, pendant, shade)
from arboretum import grove
from stage import door_lamps, stage_lamps

EBONY = (25, 20, 28)
COPPER = (178, 82, 44)
COBALT = (34, 66, 101)


def stripe(c, a, b, width, tint, face, material=optics.GOLD):
    """Lay a narrow strip on a vertical bulkhead. Keep the splats flat
    against the plane so they don't swell over the trim when seen end-on."""
    x, h, z = a
    dh, dz = b[1]-h, b[2]-z
    length = math.hypot(dh, dz)
    if not length:
        return
    count = math.ceil(length/1.8)
    rotation = (math.sin(.5*math.atan2(-dz, dh)), 0, 0)
    for i in range(count):
        t = (i+.5)/count
        c.dot((x, h+dh*t, z+dz*t), (.083, .61*length/count, width),
              tint, quat=rotation, material=material, normal=(face,0,0))


def boiler(c, x, z, face):
    """A bank of hot coals with a radial grate and a pressure gauge."""
    normal = (face,0,0)

    def point(h, a, r, relief):
        return x+face*relief, h+r*math.cos(a), z+r*math.sin(a)

    def rim(h, r, lift, width, color):
        for i in range(80):
            t = math.tau/80
            a, b = point(h,i*t,r,lift), point(h,(i+1)*t,r,lift)
            k = .78+.25*math.cos(i*t-.68)+.12*math.cos(i*t*3)
            stripe(c,a,b,width,shade(color,k),face)

    for h,r in ((42,30),(113,17)):
        for i in range(-r,r+1):
            dz = int(math.sqrt(r*r-i*i))
            for j in range(-dz,dz+1):
                light = h == 42
                if light:
                    k = .35+.36*math.cos(j*.49+math.sin(i*.35))+.42*c.rng.random()-i*.017
                    tint = (245,51+129*k,11+59*k) if i < 6 else shade((246,64,16),.58+.35*k)
                else:
                    tint = shade(CREAM,1.0-.12*math.hypot(i,j)/r)
                c.dot((x+face*2,h+i,z+j),(.25,.77,.77),tint,normal=normal,
                      material=optics.LIGHT if light else optics.ENAMEL)
        for offset,depth,width,color in ((0,3,1.01,EBONY),(2,4,1.36,COPPER),
                                         (5,3,1.35,IRON),(7,3,.52,GILT),
                                         (.62,4.23,.28,GILT),(3.85,4.22,.26,BRASS),
                                         (6.5,4,.23,PEWTER)):
            rim(h,r+offset,depth,width,color)
        for i in range(16):
            p = point(h,i*math.pi/8,r+4,5.15)
            c.dot(p,(.44,1.2,1.2),EBONY,normal=normal)
            c.dot((p[0]+face*.45,p[1]+.29,p[2]),(.28,.82,.82),GILT,normal=normal)
            a = point(h,i*math.pi/8,r+3.29,5.85)
            stripe(c,a,point(h,i*math.pi/8,r+4.71,5.85),.13,EBONY,face,optics.IRON)
    # Embed luminous clinker, embers and narrow flame tips behind the
    # radial bars. Give each grate its own seed without disturbing the deck.
    r = random.Random((x<<12)+z)
    for i in range(560):
        y = -23+48*r.random()
        span = math.sqrt(26**2-y**2)
        u = r.uniform(-span, span)
        if u > 2:
            dye = shade((251,125,30),r.uniform(.27,.88))
            size = r.uniform(.26,.67)
            c.dot((x+face*2.55,42+u,z+y),(.12,size*2,size),dye,.86,material=optics.LIGHT)
        else:
            heat = r.random()**2
            dye = (165+155*heat,25+231*heat,11+98*heat)
            c.dot((x+face*2.5,42+u,z+y),(.18,.51,r.uniform(.41,1.33)),
                  dye,.98,material=optics.LIGHT)
    for _ in range(39):
        y = r.uniform(-22,22)
        base = 42-math.sqrt(25**2-y**2)
        length = r.uniform(6,30)
        for j in range(9):
            h = base+length*j/9
            tip = z+y+1.73*math.sin(j*.62+y)
            c.dot((x+face*2.87,h,tip),(.15,length/12,1.42-.14*j),
                  (255,239-j*12,98-6*j),.81-.045*j,material=optics.LIGHT)
    for i in range(80):
        a = math.pi*i/40
        for h,b in ((42,30),(113,17)):
            stripe(c,point(h,a,b+5.9,5.2),point(h,a,b+6.56,5.2),.132,
                   PEWTER if i%5==0 else BRASS,face)
    for i in range(-3,4):
        leg = math.sqrt(30*30-(8*i)**2)
        u = z+8*i
        c.tube((x+face*4,42-leg,u),(x+face*4,42+leg,u),1.41,IRON,optics.IRON,10)
        for side,tint in ((1,BRASS),(-1,COPPER)):
            p = x+face*5
            stripe(c,(p,42-leg,u+side),(p,42+leg,u+side),.21,tint,face)
    # Raised hinge, air damper and a sliding iron latch on the firebox.
    for side in (-1,1):
        u = z+side*33
        c.tube((x+face*6,31,u),(x+face*6,53,u),1.63,BRASS,optics.GOLD)
        for h in (32,38,46,52):
            c.tube((x+face*6,h-.7,u),(x+face*6,h+.7,u),2.1,IRON,optics.IRON)
    for h in (27,54):
        length = math.sqrt(30*30-(42-h)**2)
        c.tube((x+face*6,h,z-length),(x+face*6,h,z+length),1.07,IRON,optics.IRON,8)
        for i in range(-3,4):
            c.dot((x+face*7,h,z+8*i),(.38,.49,.49),GILT,normal=normal)
    c.tube((x+face*8,42,z-40),(x+face*8,42,z-22),.83,GILT,optics.GOLD,8)
    c.dot((x+face*8,42,z-22),(2,2,2),COPPER,normal=normal)
    c.dot((x+face*9,42,z),(8,34,35),(255,92,23),.13,material=optics.LIGHT)
    rim(113,15.25,3.2,.18,EBONY)
    for i in range(-15,16):
        a = .149*i
        major = i%5 == 0
        stripe(c,point(113,a,14.5,3),point(113,a,10.8 if major else 13,3),
               .29 if major else .17,VELVET if i>8 else EBONY,face,optics.IRON)
        if major:
            c.dot(point(113,a,9.1,3),(.1,.53,.53),EBONY,normal=normal)
    for i in range(9,15):
        stripe(c,point(113,.149*i,12,3),point(113,.149*(i+1),12,3),.36,
               VELVET,face,optics.ENAMEL)
    a = .48 if z < -2400 else -.37
    stripe(c,point(113,a,-4,4),point(113,a,11,4),.48,(159,14,19),face,optics.ENAMEL)
    c.dot((x+face*5,113,z),(.8,1.62,1.62),EBONY,normal=normal)
    c.dot((x+face*5.61,113,z),(.3,.87,.87),GILT,normal=normal)
    for t in (-1,1):
        u = z+t*48
        c.tube((x,6,u),(x,172,u),4,COPPER,optics.GOLD,18)
        for offset,tint in ((2.4,BRASS),(-1.3,GILT)):
            stripe(c,(x+face*4,6,u+offset),(x+face*4,172,u+offset),.21,tint,face)
        for h in (11,74,131,165):
            circlet(c,x,h,u,5,5,1.3,GILT,count=16)
            for dh in (-1.36,1.36):
                stripe(c,(x+face*5,h+dh,u-5),(x+face*5,h+dh,u+5),.3,IRON,face,optics.IRON)


def throttle(c, x, z, face):
    # A flanged steam line behind a six-spoke valve. Keep the bent pipe,
    # spindle and wheel at different depths as you walk past the housing.
    def point(angle,r,depth):
        return (x+face*depth,44+r*math.cos(angle),z+r*math.sin(angle))

    normal = (face,0,0)
    for side in (-1,1):
        u = z+side*33
        for a,b in ((9,44),(44,111),(111,145)):
            c.tube((x+face*4,a,u),(x+face*4,b,u),2.6,BRASS,optics.GOLD)
        c.tube((x+face*4,44,z),(x+face*4,44,u),4.02,COPPER,optics.GOLD)
        for h in (15,36,52,79,98,128):
            c.tube((x+face*4,h-1,u),(x+face*4,h+1,u),3.64,GILT,optics.GOLD)
        for dz in (10,24):
            v = z+side*dz
            c.tube((x+face*4,44,v-1),(x+face*4,44,v+1),6,BRASS,optics.GOLD)
        # The slotted vent above the wheel is backed by warm firebrick.
        for h in range(102,127,4):
            p = x+face*2
            stripe(c,(p,h,z),(p,h,z+side*23),1.2,EBONY,face,optics.IRON)
            stripe(c,(p,h+.74,z),(p,h+.74,z+side*23),.26,COPPER,face)
    c.tube((x+face,44,z),(x+face*17,44,z),6,BRASS,optics.GOLD,16)
    red = (162,32,18)
    for i in range(6):
        a = math.tau*i/6+.18
        c.tube(point(a,3,13),point(a,20,17),1.2,red,optics.ENAMEL,8)
        c.dot(point(a,20,18),(.7,1.1,1.1),GILT,normal=normal)
    for i in range(72):
        a,b = math.tau*i/72,math.tau*(i+1)/72
        tint = shade(red,.94+.21*math.cos(a))
        for r,depth,width,dye in ((19,16,1.0,EBONY),(20,17,1.08,tint),
                                   (20.6,17.54,.24,COPPER),(21.1,17.3,.17,GILT)):
            stripe(c,point(a,r,depth),point(b,r,depth),width,dye,face,optics.ENAMEL)
        stripe(c,point(a,6,18),point(b,6,18),.46,GILT,face)
    for i in range(6):
        a = math.tau*i/6
        stripe(c,point(a,3,18.8),point(a+math.pi/3,3,18.8),.57,IRON,face,optics.IRON)
    c.dot(point(0,0,19),(.3,1.61,1.61),GILT,normal=normal)
    for side in (-1,1):
        u = z+side*33
        # Reflected pinstripes on the patinated feed pipes and yokes.
        for dz,depth,tint in ((-2,6.14,EBONY),(-1.4,6.52,GILT),(.9,6.71,CREAM),(1.52,6.56,COPPER)):
            p = x+face*depth
            stripe(c,(p,10,u+dz),(p,145,u+dz),.2,tint,face)
        for h in (15,36,52,79,98,128):
            for offset in (-1.27,1.27):
                circlet(c,x+face*4,h+offset,u,3.91,3.91,.28,EBONY,optics.IRON,count=24)
                circlet(c,x+face*4,h+offset*.61,u,3.97,3.97,.22,GILT,count=24)
            for i in range(-3,4):
                a = i*math.pi/7
                c.dot((x+face*(4+4*math.cos(a)),h,u+4*math.sin(a)),(.42,.43,.48),
                      COPPER,normal=normal)
        for h in (39.86,40.37,47.67,48.27):
            p = x+face*7.92
            stripe(c,(p,h,z),(p,h,u),.19,GILT if h%1>.5 else EBONY,face)
        for h in (100,128):
            p = x+face*3.45
            stripe(c,(p,h,z),(p,h,z+side*25),.21,BRASS,face)
            stripe(c,(p,h+.62,z),(p,h+.62,z+side*25),.19,GILT,face)
        # Quarter-circle brackets around the exhaust damper.
        for sign in (-1,1):
            for r in (3.5,5,8):
                for j in range(12):
                    def arc(k):
                        a = math.pi*k/24
                        return (x+face*2.7,114+sign*(20-r*math.cos(a)),
                                z+side*(29-r*math.sin(a)))
                    stripe(c,arc(j),arc(j+1),.21,COPPER if r==5 else GILT,face)
    for i in range(6):
        a = math.tau*i/6+.18
        for d in (-1,1):
            stripe(c,point(a+.11*d,5.4,17),point(a+.05*d,19.6,18.2),
                   .23,COPPER if d==1 else EBONY,face)
        for j in range(12):
            t = a+math.pi*j/36
            stripe(c,point(t,18.4,18),point(t,19.64,18),.13,BRASS,face)
        c.dot(point(a,20,18.51),(.23,.86,.86),IRON,normal=normal)
        c.dot(point(a,20,18.86),(.15,.6,.6),GILT,normal=normal)
    for radius,depth,width,dye in ((4,19,.21,GILT),(5.2,19,.18,COPPER),(21.6,18,.19,GILT)):
        for j in range(96):
            stripe(c,point(j*math.pi/48,radius,depth),point((j+1)*math.pi/48,radius,depth),
                   width,dye,face)


def embossed_plates(c, x, face):
    """Stamped panels between the grates, with hammered edges."""
    n = (face,0,0)
    for z in range(-2592,-2208,24):
        for h in range(5,141,34):
            def pt(a,b,d):
                return x+face*d,h+b,z+a
            for inset,dye in ((.61,EBONY),(.99,shade(COPPER,.56))):
                p = [pt(inset,inset,.65),pt(24-inset,inset,.65),
                     pt(24-inset,34-inset,.65),pt(inset,34-inset,.65)]
                for a,b in zip(p,p[1:]+p[:1]):
                    stripe(c,a,b,.2,dye,face,optics.IRON)
            for A in (2.1,21.9):
                for B in (2,32):
                    c.dot(pt(A,B,.99),(.15,.76,.76),EBONY,normal=n)
                    c.dot(pt(A,B+.12,1.23),(.21,.47,.47),BRASS,normal=n)
    for z in (-2577,-2237):
        for h in (23,62,112):
            for i in range(6):
                d = 6+i*3.2
                p = (x+face*1.92,h+13-d,z-8)
                q = (x+face*1.92,h+13-d,z+8)
                stripe(c,p,q,.81,EBONY,face,optics.IRON)
                stripe(c,(p[0],p[1]+1,p[2]),(q[0],q[1]+1,q[2]),.18,BRASS,face)


def gallery(c):
    # The two housings in palace.py are offset one bay from mirror symmetry.
    for x,face in ((-672,1),(704,-1)):
        c.tile((x,1,-2592),(0,0,384),(0,147,0),4.4,IRON,optics.IRON,(face,0,0))
        embossed_plates(c,x,face)
        for z in (-2512,-2304):
            boiler(c,x,z,face)
        throttle(c,x,-2408,face)
        for h in (4,85,91,141,147):
            for dh,lift,r,tint in ((0,2,1.24,BRASS),(1.4,2.85,.27,GILT),(-1.4,2.85,.23,EBONY)):
                p = x+face*lift
                stripe(c,(p,h+dh,-2592),(p,h+dh,-2208),r,tint,face)
            for z in range(-2584,-2208,16):
                c.dot((x+face*3.7,h,z),(.37,.85,.85),IRON)
                c.dot((x+face*4,h+.3,z),(.23,.51,.51),PEWTER)
    # Long pipes stay above the combat sightlines, even looking back up
    # from the lower grates. Warm metal alternates with patinated ribs.
    for side in (-1,1):
        for dx,r,tint in ((368,5,IRON),(411,9,COPPER),(438,5,BRASS)):
            x = side*dx
            c.tube((x,169,-2687),(x,169,-2081),r,tint,optics.GOLD)
            for z in range(-2660,-2081,123):
                c.tube((x,169,z-4),(x,169,z+4),r+1.7,GILT,optics.GOLD)
        x = side*440
        c.rod((x,116,-2288),(x,169,-2288),1.21,BRASS)
        lamp(c,x,109,-2288,False,light=False)
    for z in range(-2656,-2082,144):
        for h,r,tint in ((154,2.2,IRON),(159,.91,GILT),(187,3,IRON)):
            c.rod((-668,h,z),(701,h,z),r,tint)
        for x in range(-664,682,56):
            curve(c,[(x,155,z),(x+28,186,z),(x+56,155,z)],1.51,BRASS)
            c.dot((x,155,z+1),(2,2,2),GILT)
    for i in range(3):
        z,h = -2560-i*64, -12*(i+1)+1
        for x in range(-508,512,10):
            c.rod((x,h,z),(x,h,z+64),1.3,PEWTER,optics.IRON)
        for v in (z+2,z+33,z+62):
            c.rod((-512,h+.7,v),(512,h+.7,v),1.78,IRON,optics.IRON)
            for x in range(-496,512,32):
                c.dot((x,h+1.9,v),(1,.63,1),GILT)


def pilot(c):
    # The final WAD leaves the stair approach open all the way to the
    # threshold. Inlay its chart rose and suspend a clock above the helm.
    medallion(c,0,1.83,3072,139,GILT,COBALT,16)
    for side in (-1,1):
        x = side*168
        c.rod((x,125,3140),(x,224,3140),.84,BRASS)
        lamp(c,x,118,3140,False,light=False)
    # A star clock, visible from either landing. Work from the inner
    # glass out to the bezel. The cabin behind it remains visible through
    # the dark panes. North and south each have their own gilt dial.
    x, h, z = 0, 151, 3264
    def point(angle, radius, depth=0):
        return (x+math.sin(angle)*radius, h+math.cos(angle)*radius, z+depth)

    def hoop(radius, depth, size, tint, finish=optics.GOLD):
        n = max(32, math.ceil(radius*math.tau/2.3))
        curve(c, [point(i*math.tau/n, radius, depth) for i in range(n+1)], size, tint, finish)

    for r, w, ink in ((52, 1.81, EBONY), (49, 2.67, COPPER), (46, 1.84, BRASS)):
        hoop(r, 0, w, ink)
    for sign in (-1,1):
        n = (0,0,sign)
        for r, w, ink in ((53, .48, GILT), (51.6, .37, GILT), (48, .46, EBONY),
                          (45, .9, GILT), (38.5, .52, GILT), (37.4, .23, CREAM),
                          (29.4, .52, BRASS)):
            hoop(r, sign*2.8, w, ink)
        for i in range(60):
            a = math.tau*i/60
            r = 39.25 if i%5==0 else 41.69
            c.rod(point(a,r,sign*3.1),point(a,44,sign*3.1),.43 if i%5==0 else .27,GILT,
                  optics.GOLD,n,pitch=1.1)
            c.dot(point(a,49.9,sign*3.25),(.51, .51, .36),CREAM,material=optics.GOLD,normal=n)
        for i in range(12):
            a = i*math.pi/6
            # Pointed hour diamonds and the opal mounted over each tip.
            rim = [point(a+dt, r, sign*3.31) for dt, r in
                   ((0,29.3),(-.073,34.6),(0,38.3),(.073,34.6),(0,29.3))]
            curve(c,rim,.41,GILT,optics.GOLD,n)
            c.dot(point(a,34.2,sign*3.39),(1.15,1.41,.63),GLASS,material=optics.STAIN,normal=n)
        for i in range(16):
            a = i*math.pi/8
            r = 29 if i%4==0 else 21 if i%2==0 else 13
            for side in (-1,1):
                dye = GILT if side == 1 else BRASS
                c.rod(point(a+side*.37,5,sign*2), point(a,r,sign*2),.42,dye,optics.GOLD,n,pitch=1.72)
            c.rod(point(a,1,sign*2),point(a,r,sign*2),.39,CREAM,optics.GOLD,n)
        for a,r in ((-.49,25),(1.23,40)):
            for d,tint,w in ((3.73,EBONY,1.09),(4.42,GILT,.69)):
                c.rod(point(a,-6,sign*d),point(a,r,sign*d),w,tint,optics.GOLD,n,pitch=2)
            for side in (-1,1):
                c.rod(point(a+side*.085,r-5,sign*4.23),point(a,r,sign*4.23),.6,GILT,optics.GOLD,n)
        c.dot(point(0,0,sign*4.28),(2.2,2.2,.88),COPPER,material=optics.GOLD,normal=n)
        c.dot(point(0,0,sign*5.2),(1,1,.45),CREAM,material=optics.SILVER,normal=n)
    # Cobalt glass, deeper around the outside, and a constellation
    # of bright flecks confined to the spaces between the compass rays.
    for i in range(39):
        r = 1.2*i+.6
        count = math.ceil(math.tau*r/1.2)
        for j in range(count):
            a = j*math.tau/count
            blue = shade(COBALT, .59+.2*math.sin(a*12)+.5*(1-r/48))
            c.dot(point(a,r),(.84,.84,.27),blue,.79,material=optics.STAIN,normal=(0,0,-1))
    for j in range(24):
        a = (j+.5)*math.tau/24
        r = 16+4*(j%3)
        c.dot(point(a,r),(.48,.48,1.73),CREAM,material=optics.LIGHT)
    for anchor in (-31,31):
        c.tube((anchor,193,z),(anchor,224,z),.93,BRASS,optics.GOLD,8)
        for level in (195,198,211,220,222):
            circlet(c,anchor,level,z,2,2,.54,GILT,count=12)


def orpheum(c):
    for x,h,z in stage_lamps():
        c.rod((x,h+8,z),(x,208,z),.83,BRASS)
        lamp(c,x,h,z,False,light=False)
    # The front edge of the keyboard is above the eye on the lower aisle.
    # Give the keys actual faces and a lacquered case on the audience side.
    east = (1,0,0)
    c.tile((-2078,12,832),(0,0,160),(0,59,0),2,EBONY,optics.LACQUER,east)
    c.tile((-2092,74,832),(0,0,160),(16,0,0),2.7,EBONY,optics.LACQUER)
    for i in range(52):
        z = 832+i*160/52
        ivory = shade(CREAM,.9+.08*math.cos(i*.47))
        c.tile((-2076,70,z),(0,0,2.84),(0,3.5,0),.54,ivory,optics.MARBLE,east)
        c.tile((-2092,74.3,z),(16,0,0),(0,0,2.84),1.25,ivory,optics.MARBLE)
        stripe(c,(-2075.8,70,z),(-2075.8,73.6,z),.13,EBONY,1,optics.LACQUER)
        stripe(c,(-2075.8,73.5,z),(-2075.8,73.5,z+2.73),.22,CREAM,1,optics.MARBLE)
        # A0 through C8. The 36 raised keys start behind the ivory lip.
        if i < 51 and i%7 not in (1,4):
            c.tile((-2082,74,z+2.07),(0,0,1.83),(0,2.5,0),.51,EBONY,optics.LACQUER,east)
            c.tile((-2092,76.4,z+2.07),(10,0,0),(0,0,1.83),.89,EBONY,optics.LACQUER)
            stripe(c,(-2081.7,76.4,z+2.13),(-2081.7,76.4,z+3.68),.14,PEWTER,1,optics.SILVER)
    for h,width in ((16,.69),(21,.39),(64,.39),(68,.69)):
        stripe(c,(-2076,h,832),(-2076,h,992),width,BRASS,1)
        stripe(c,(-2076,h+.81,832),(-2076,h+.81,992),.15,GILT,1)
    for side in (-1,1):
        for dz in (35,67,73):
            z = 912+side*dz
            stripe(c,(-2076,20,z),(-2076,65,z),.52,BRASS,1)
            stripe(c,(-2076,20,z+1),(-2076,65,z+1),.19,GILT,1)
        profile = [(-2075,h,912+side*dz) for dz,h in (
            (0,24),(10,25),(14,29),(16,35),(13,43),(14,52),(19,58),(22,56),(20,53)
        )]
        for a,b in zip(profile,profile[1:]):
            stripe(c,a,b,.85,BRASS,1)
            stripe(c,(-2074.8,a[1]+.24,a[2]),(-2074.8,b[1]+.24,b[2]),.28,GILT,1)
        # Inlaid fan shells on either side of the lyre.
        z = 912+side*51
        for i in range(15):
            t = (i-7)*.174
            r = 12.6+1.08*(i%2)
            tip = (-2075,36+r*math.cos(t),z+r*math.sin(t))
            stripe(c,(-2075,34,z),tip,.21,GILT,1)
            c.dot(tip,(.25,.51,.51),CREAM,normal=east)
        for h in (31,33,35):
            stripe(c,(-2075,h,z-h+29),(-2075,h,z+h-29),.35,GILT,1)
        for i in range(7):
            z = 912+side*(36+5*i)
            for h in (24,61):
                c.dot((-2075,h,z),(.37,.78,.78),GILT,normal=east)
    for i in range(-4,5):
        z = 912+i*2.7
        stripe(c,(-2075,25+i*i*.31,z),(-2075,50,z),.18,CREAM,1,optics.SILVER)
        c.dot((-2074,51.6,z),(.25,.45,.45),GILT,normal=east)
    stripe(c,(-2074,50,898),(-2074,50,926),.62,GILT,1)
    # A blackwood soundboard with a scalloped lid and a cast
    # brass escutcheon. Etch the vines into the wood around the lyre.
    for height, sign in ((20,1),(65,-1)):
        for z0 in range(835, 980, 14):
            trace = []
            for j in range(19):
                z = z0+14*j/18
                h = height+sign*(1.24+.83*math.sin(j*math.tau/18))
                trace.append((-2075.48,h,z))
            for a,b in zip(trace,trace[1:]):
                stripe(c,a,b,.115,GILT,1)
            c.dot((-2075.38,height+sign*1.14,z0+7),(.135,.38,.39),PEWTER,material=optics.SILVER,normal=east)
    for side in (-1,1):
        for j in range(7):
            z = 912+side*(35.9+5*j)
            for h in (24,61):
                for radius,ink in ((1.64,BRASS),(1.22,CREAM)):
                    curve(c,[(-2074.91,h+radius*math.cos(t*math.pi/11),z+radius*math.sin(t*math.pi/11))
                             for t in range(23)],.162,ink,optics.GOLD,east)
                c.dot((-2074.2,h,z),(.21,.38,.38),GLASS,material=optics.ENAMEL,normal=east)
        for h in (20,65):
            corner = 912+side*34
            for j in range(5):
                radius = j*1.26+2.19
                curve(c,[(-2075.27,h+(1 if h==20 else -1)*radius*math.cos(t*math.pi/34),
                          corner-side*radius*math.sin(t*math.pi/34)) for t in range(18)],
                      .21, BRASS, optics.GOLD, east)
        for j in range(3):
            extent = 19+j*2
            a = (-2075.18,30.94+j*1.53,912+side*extent)
            b = (-2075.18,42+j*1.53,912+side*(extent-2))
            d = (-2075.18,54-j*1.53,912+side*(extent+4))
            for p,q in ((a,b),(b,d)):
                stripe(c,p,q,.152,GILT,1)
            c.dot(d,(.34,.81,.61),BRASS,material=optics.GOLD,normal=east)
    # A half-open lid above the WAD's stepped keyboard. Fan the strings
    # from the cast plate towards the curved back of the piano.
    for z in range(801,1024,2):
        u = (z-802)/221
        length = 68+47*math.cos(u*math.pi*.6)
        rear = -2117-length
        tall = 95+.51*length
        c.rod((-2117,92,z),(rear,92,z),1.19,EBONY,optics.LACQUER)
        c.rod((-2125,94,z),(rear+7,94,z),.24,GILT)
        c.rod((rear,94,z),(rear,96,z),1.4,BRASS)
        c.rod((rear,95,z),(-2117,tall,z),1.25,EBONY,optics.LACQUER)
        c.dot((-2117,tall,z),(1,1,1.77),BRASS)
        c.dot((rear,92,z),(2,2,1.65),EBONY)
    for z in (806,1018):
        c.tube((-2137,94,z),(-2117,147 if z==806 else 123,z),1.45,BRASS,optics.GOLD,8)
    for h,r,tint in ((73,1.55,EBONY),(78,.5,GILT),(87,1.47,BRASS),(91,2,EBONY)):
        c.rod((-2110,h,813),(-2110,h,1011),r,tint)
    for z in (824,1000):
        c.rod((-2110,76,z),(-2080,76,z),2.41,EBONY)
    # Fluted curtains and gilt tassels at the back of the dais.
    for z in range(580,1248,6):
        t = math.sin((z-580)*math.tau/41)
        u = (z-580)%168/168
        x = -2357+6*t
        c.rod((x,48,z),(x,208,z),4.39,shade(VELVET,.75+.31*t),optics.VELVET)
        h = 187-31*math.sin(math.pi*u)
        c.rod((x+8,h,z),(x+8,208,z),4.36,shade(VELVET,1+.27*t),optics.VELVET)
        c.dot((x+10,h,z),(2.46,2,4.64),GILT)
        if z%18 == 4:
            pendant(c,x+10,h-5,z,2.8)


def silver_service(c):
    for x in (1408,2016):
        c.tile((x-20,35.6,-1311),(40,0,0),(0,0,574),3,COBALT,optics.LINEN)
        for side in (-1,1):
            for dx in (16,19):
                c.rod((x+side*dx,36,-1311),(x+side*dx,36,-737),.53,GILT)
            u = x+side*68
            for z in range(-1264,-735,80):
                # Gilded porcelain, a three-tined fork, knife and claret glass.
                c.dot((u,36,z),(12.2,.48,12.2),CREAM,material=optics.MARBLE)
                for r,tint in ((14,GILT),(13,COBALT),(10,CREAM),(9,COBALT)):
                    circlet(c,u,36.4,z,r,r,.46,tint,count=32)
                for k in (-1,1):
                    v = z+k*19
                    c.rod((u+side*11,36,v),(u,36,v),.76,PEWTER)
                    if k==side:
                        c.rod((u,36,v),(u-side*11,36,v),1.13,PEWTER)
                    else:
                        for dz in (-1.42,0,1.42):
                            c.rod((u,36,v+dz),(u-side*7,36,v+dz),.23,PEWTER)
                a,b = u-side*21,z+side*13
                c.rod((a,36,b),(a,43,b),.39,PEWTER)
                for h,r in ((36,3),(43,1.8),(47,3.55),(51,3.15)):
                    circlet(c,a,h,b,r,r,.27,PEWTER,count=15)
                c.dot((a,46,b),(2.7,1.86,2.7),VELVET,.91,material=optics.ENAMEL)
                c.dot((a,47,b),(3,4,3),GLASS,.21,material=optics.SILVER)
        for z in (-1216,-864):
            a = x-80 if x==1408 else x-16
            c.rod((a,148,z),(a,192,z),.84,BRASS)
            lamp(c,a,138,z,False,light=False)
        circlet(c,x,37,-1024,17,22,1.27,GILT,count=44)
        for i in range(18):
            a = i*math.tau/18
            r = 13 if i%2 else 6
            c.dot((x+r*math.cos(a),41+(13-r)*.65,-1024+r*1.25*math.sin(a)),
                  (4,4,4),[VELVET,JADE,(196,95,33)][i%3],material=optics.ENAMEL)


def conservatory(c,ship):
    for side in (-1,1):
        for z in (672,896,1120):
            x = 1664+side*392
            c.rod((x,150,z),(x,ship.grid[x//32,z//32].height,z),.86,PEWTER)
            lamp(c,x,142,z,True,light=False)
    for x in (1248,2016):
        for z in (576,1120):
            # One original flowerbed has become the Glasshouse entrance.
            if ship.grid[x//32,z//32].walk:
                continue
            grove(c, x+16, z+16)


def guards(c):
    for side in (-1,1):
        x = 2624*side
        for z in (-1536,-512,512,1536):
            lamp(c,x,108,z,True,light=False)
            c.rod((x,116,z),(x,148,z),1.06,PEWTER)
            if z==1536:
                continue
            def pt(i):
                return x,148-22*math.sin(i*math.pi/24),z+i*1024/24
            curve(c,[pt(i) for i in range(25)],.69,IRON)
            for i in range(1,24):
                u,h,v = pt(i)
                c.rod((u,h,v),(u,h-5,v),.57,BRASS)
                c.dot((u,h-7,v),(1.83,2.79,1.83),CREAM if i%3 else GLASS,material=optics.LIGHT)
                c.dot((u,h-7,v),(6,7,6),GILT if i%3 else GLASS,.23,material=optics.LIGHT)


def thresholds(c, ship):
    """Fluted pilasters, a rolled arch and a rose window at each engine door.

    The player can approach a pier from either side. The outer trim stays
    outside the opening cut in the native foreground in arena/portals.js.
    """
    for gate, side, face, x, z in door_lamps(ship):
        mode = gate["portal"]
        warm = mode in ("boarding", "hunt")
        trim, shine, light, enamel = ((BRASS, GILT, (255, 165, 66), VELVET) if warm else
                                      (PEWTER, (184, 224, 213), (98, 232, 246), COBALT))
        metal = optics.GOLD if warm else optics.SILVER
        normal = (0, 0, face)

        def point(u, h, d):
            return x + side*u, h, z + face*d

        def bar(a, b, radius, tint, finish=metal):
            c.rod(point(*a), point(*b), radius, tint, finish, normal)

        # A recessed lacquer field with a beaded edge.
        c.tile(point(-15, 2, .9), (30*side, 0, 0), (0, 108, 0), 2.1,
               shade(enamel, .43), optics.LACQUER, normal)
        for f in (-1, 1):
            u = 12.4*f
            c.tube(point(u, 5, 2), point(u, 108, 2), 1.35, trim, metal, 8)
            for h in (5, 11, 23, 91, 103, 108):
                bar((u-2.5,h,2.6), (u+2.5,h,2.6), .71, shine)
            for h in range(15, 102, 5):
                c.dot(point(9.5*f, h, 2), (.46, .46, .38), shine, material=metal, normal=normal)
        for h in (4, 7, 106, 109):
            bar((-14,h,2.2), (14,h,2.2), .7, trim)

        # The two high points taper to a starburst. Each stop has a
        # different number of petals, even in monochrome.
        def rose(a, r, d):
            return point(r*math.cos(a), 57 + 1.46*r*math.sin(a), d)

        petals = {"boarding": 12, "lantern": 8, "extraction": 6, "hunt": 4}[mode]
        for end in (-1, 1):
            for f in (-1, 1):
                points = [point(f*u, 57+end*h, 3) for u,h in
                          ((8,4),(9,12),(6,20),(2.5,26),(4,33),(0,45))]
                curve(c, points, .56, trim, metal, normal)
            bar((0,57+end*14,3), (0,57+end*43,3), .36, shine)
            c.dot(point(0,57+end*32,3.6), (1.25, 3.4, .7), light, material=optics.LIGHT)
        for r, tint in ((8, trim), (7.1, shine), (3, trim)):
            curve(c, [rose(k*math.tau/40, r, 3.7) for k in range(41)], .52, tint, metal, normal)
        for i in range(petals):
            t = (i+.5)*math.tau/petals
            c.rod(rose(t, 3.3, 3.5), rose(t, 6.8, 3.5), .62, light, optics.LIGHT)
        c.dot(point(0,57,4.5), (2.2,3.5,1.3), CREAM, material=optics.LIGHT)
        c.dot(point(0,57,5.8), (7.5,12,4.1), light, .21, material=optics.LIGHT)

        # The opening is at the south edge of the piers, not at their centre.
        if face < 0:
            rim = [(-22,1), (-22,86), (-33,104), (-56,115), (-80,115)]
            for a, b in zip(rim, rim[1:]):
                c.tube(point(*a,0), point(*b,0), 1.8, trim, metal, 8)
            curve(c, [point(u,h,1.8) for u,h in rim], .54, shine, metal, normal)
            for h in range(7, 85, 7):
                bar((-21,h,.8), (-15,h,.8), .49, trim)


def furnish(c,ship):
    gallery(c)
    pilot(c)
    orpheum(c)
    silver_service(c)
    conservatory(c,ship)
    guards(c)
    thresholds(c, ship)
