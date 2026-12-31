"""Light the Bonded Freight and Dead Letter Quay districts of MAP01."""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lantern"))
import optics
from carve import (Cloud, IRON, PEWTER, BRASS, GILT, GLASS, CREAM, curve, lamp,
                   circlet, medallion, pendant)
from promenade import barriers_for, planes, panels
from footlights import district
from stage import palace, fixtures


def cartouche(c, at, span, normal, hunt, number):
    """The same pier number reads left to right from all four approaches."""
    brass, rim = (PEWTER, GLASS) if hunt else (BRASS, GILT)
    ink = (14, 40, 48) if hunt else (82, 23, 25)
    centre = span/2

    def pos(u, h, relief):
        return at(centre+u, 57+h, relief)

    def rimline(points, radius, tint, relief, finish):
        for a,b in zip(points,points[1:]):
            c.rod(pos(*a,relief),pos(*b,relief),radius,tint,finish,normal,pitch=2)

    # Clipped enamel corners with two separate brass lips. The top
    # bevel catches the skylight above the lettering.
    for j in range(-8,9):
        w = min(16, 21-abs(j))
        for i in range(-w, w+1):
            c.dot(pos(i,j,3.8),(.73,.72,.73),ink,material=optics.ENAMEL,normal=normal)
    for u,v,r,tint in ((17,9,.85,brass),(15.5,7.5,.26,rim)):
        rimline([(-u,-v+3),(-u,v-3),(-u+3,v),(u-3,v),(u,v-3),(u,-v+3),
                 (u-3,-v),(-u+3,-v),(-u,-v+3)],r,tint,4.6,optics.GOLD)
    for side in (-1,1):
        c.dot(pos(14*side,0,5),(1,.95,1),brass,material=optics.GOLD,normal=normal)
        c.dot(pos(14*side,.34,5.55),(.34,.23,.34),CREAM,material=optics.LIGHT)
    label = ("I","II","III","IV","V","VI","VII","VIII","IX","X","XI","XII")[number-1]
    width = {"I": 4.4, "V": 7.8, "X": 7.8}
    x = -sum(width[k] for k in label)/2
    for k in label:
        mid = x+width[k]/2
        lines = [[(mid, -4.35),(mid,4.35)]]
        if k == "V":
            lines = [[(mid-3.1,4.35),(mid,-4.35),(mid+3.1,4.35)]]
        if k == "X":
            lines = [[(mid-3*s,4.35),(mid+3*s,-4.35)] for s in (-1,1)]
        for line in lines:
            rimline(line,.69,brass,4.85,optics.GOLD)
            rimline(line,.43,CREAM,5.42,optics.LIGHT)
            for u,v in (line[0],line[-1]):
                rimline([(u-1.1,v),(u+1.1,v)],.36,CREAM,5.42,optics.LIGHT)
        x += width[k]


def arcade(c, ship, grid, hunt):
    offset = 2240 if hunt else 0
    planes(c, grid)
    panels(c, grid)
    # The proxy lights used by Retina correspond to physical lamps in
    # each aisle. Match the fixture height to the local beam or roof.
    for x, h, z, r, g, b, radius in fixtures(ship):
        x -= 4800
        z -= offset
        if not (-1024 <= x < 1024 and -768 <= z < 768):
            continue
        bay = grid[x//32,z//32]
        if not bay.walk:
            continue
        c.lights.append((x, h, z, r, g, b, radius))
        lamp(c, x, h, z, hunt, light=False)
        # Suspended fixtures leave the open floodway clear down to eye level.
        anchor = 196 if bay.top == "F_SKY1" else bay.height
        c.rod((x,h+11,z), (x,anchor,z), .66, BRASS)
        if bay.top == "F_SKY1":
            c.rod((x-144,anchor+21,z), (x,anchor,z), .41, IRON)
            c.rod((x+144,anchor+21,z), (x,anchor,z), .41, IRON)
    # Riveted buttresses, double braces and a light below the cornice.
    # Use the same twelve cover rectangles as the renderer and simulator.
    metal, light = (PEWTER, GLASS) if hunt else (BRASS, GILT)
    for number, (left, near, right, far) in enumerate(ship.basin["PIER"], 1):
        height = grid[left//32,far//32-1].step
        corners = [(left,near), (right,near), (right,far), (left,far)]
        for (x,z),(xx,zz) in zip(corners, corners[1:]+corners[:1]):
            span = math.hypot(xx-x,zz-z)
            dx,dz = (xx-x)/span,(zz-z)/span

            def at(u,y,relief=1):
                return x+u*dx+relief*dz, y, z+u*dz-relief*dx

            normal = (dz,0,-dx)
            # The X braces stand proud of the timber seams. Light falls off
            # into the join with the floor along the full length of the shoe.
            for t in range(0,int(span),16):
                a,_,b = at(t+8,0,1.5)
                c.foot(a,.65,b,9 if dx else 2.4,9 if dz else 2.4,.54)
                if t:
                    c.rod(at(t,16,.7), at(t,height-21,.7), .47, (23,14,18), optics.OAK, normal)
                    c.rod(at(t+.92,16,.8), at(t+.92,height-21,.8), .32, metal, optics.OAK, normal)
            cartouche(c, at, span, normal, hunt, number)
            for high in (10,16,height-21,height-17,height-9):
                c.rod(at(0,high), at(span,high), .84, metal)
                c.rod(at(0,high+1.3), at(span,high+1.3), .24, light)
            for t in range(0,int(span),32):
                for rise in (13,height-13):
                    c.dot(at(t+16,rise,1.6), (1.4,1.52,1.4), light)
            for u in (6,span-6):
                c.rod(at(u,0), at(u,height), 1.65, IRON)
                for du in (-1.5,1.5):
                    c.rod(at(u+du,0,2), at(u+du,height,2), .47, light)
            sections = math.ceil(span/108)
            for i in range(sections):
                a = span*i/sections+7
                b = span*(i+1)/sections-7
                for u,v in ((a,b),(b,a)):
                    c.rod(at(u,17), at(v,height-23), 1.28, metal)
                    for k in (-2.2,2.2):
                        c.rod(at(u+k,17,1.3), at(v+k,height-23,1.3), .29, light)
                    for j in range(7):
                        t = (j+.5)/7
                        c.dot(at(u+(v-u)*t,17+(height-40)*t,2.2),(.91,.91,.91),light)
                c.rod(at(a,height-30), at(b,height-30), .69, light, optics.LIGHT)
    # The lockers and lift stay conspicuous against either district palette.
    for x,z in ship.basin["CACHE"]:
        for h,r,dye in ((1.8,29,BRASS),(2.2,26,GILT),(2.4,24,CREAM)):
            circlet(c,x,h,z,r,r,.65,dye)
        for dx in (-26,26):
            for dz in (-26,26):
                c.rod((x+dx,108,z+dz), (x+dx,143,z+dz), .82, metal)
                pendant(c,x+dx,106,z+dz,4)
        c.lights.append((x,89,z,*optics.WARM,132))


def carve(hunt):
    c = Cloud(178 if hunt else 77)
    ship = palace()
    offset = 2240 if hunt else 0
    grid = {(x-4800//32,y-offset//32):ship.grid[x,y]
            for x,y in ship.district_cells if -768 <= y*32-offset < 768}
    arcade(c,ship,grid,hunt)
    metal = PEWTER if hunt else BRASS
    wick = (101, 237, 205) if hunt else (255, 166, 84)
    # Marquetry follows the two steps of the actual lift. The inlay gives
    # arriving passengers a recognizable home mark seen from either arcade.
    for size, height in [(128, 6), (64, 12)]:

        def inlay(x, h, z):
            plank = (
                0.9 + 0.13 * math.sin(z * 0.38 + x * 0.019) + 0.08 * math.sin(x * 0.12)
            )
            tone = (38, 89, 81) if hunt else (119, 57, 35)
            return tuple(round(v * plank) for v in tone)

        c.tile((-size, height + 0.8, -size), (size * 2, 0, 0),
               (0, 0, size * 2), 3.15, inlay, optics.OAK,alpha=.12)
        for pad,dye in ((1,GILT),(5,metal),(9,IRON)):
            edge = size-pad
            c.outline([(x,height+.65,z) for x,z in [(-edge,-edge),(-edge,edge),
                       (edge,edge),(edge,-edge),(-edge,-edge)]],.68,dye)
        # Inset the direction marks on the outer step and cast a
        # second rim on the inside of the brass track.
        if size == 128:
            for k in range(16):
                a = math.pi*k/8
                r = 95
                outline = [(t*math.cos(b),height+.59,t*math.sin(b))
                           for t,b in [(86,a),(r,a-.042),(106,a),(r,a+.042),(86,a)]]
                c.outline(outline,.58,metal)
                for x,h,z in outline[:-1]:
                    c.dot((x,h+.09,z),(.56,.12,.56),CREAM,material=optics.GOLD)
    # The lift is often seen from one pace away. Inlay narrow bands in
    # the floor plane so the edges stay sharp when viewed almost side-on.
    for size, h, radii in ((128,7.8,(83,111)), (64,13.8,(24,39,56))):
        for r in radii:
            for delta, width, dye in ((-2.65,.28,IRON), (-1.56,.46,metal), (0,1.02,GILT), (1.6,.33,IRON), (2.23,.24,CREAM)):
                radius = r+delta
                c.outline([(radius*math.cos(i*math.tau/160),h,radius*math.sin(i*math.tau/160))
                           for i in range(161)],width,dye)
        for side in (-1,1):
            for k in range(-size+12,size-11,8):
                for x,z in ((side*(size-5),k), (k,side*(size-5))):
                    c.dot((x,h+.14,z), (.7,.08,.7), CREAM,material=optics.GOLD)
    medallion(c,0,14,0,53,CREAM,GLASS if hunt else GILT,16)
    c.lights.append((0,119,0,*optics.COOL,244))
    # Open ironwork around the central lift leaves sightlines down all four avenues.
    for lat in range(8):
        a = math.tau * lat / 8
        x, z = 100 * math.sin(a), 100 * math.cos(a)
        c.rod((x, 158, z), (x * 0.64, 206, z * 0.64), 2.6, metal)
        lamp(c, x, 146, z, hunt)
    for radius, height in [(100, 157), (96, 163), (67, 205), (61, 211)]:
        circlet(c,0,height,0,radius,radius,1.83,metal,count=96)
        circlet(c,0,height+2.2,0,radius,radius,.63,wick,count=96)
    for i in range(32):
        a = i*math.pi/16
        x,z = math.cos(a),math.sin(a)
        c.rod((x*64,209,z*64), (x*43,286,z*43), .83, metal)
        curve(c,[(x*98,163,z*98), (x*87,189,z*87), (x*67,205,z*67)], .72, GILT)
        pendant(c,x*98,152,z*98,2.85,hunt)
    for r,h in ((43,286),(29,302),(8,316)):
        circlet(c,0,h,0,r,r,1.56,metal)
    for side in (-1, 1):
        for j, z in enumerate((-576, -256, 128, 448)):
            x = side * (860 if j % 2 else 540)
            c.foot(x, .7, z, 6.6, 6.6)
            c.rod((x, 0, z), (x, 245, z), 3.5, IRON)
            c.rod((x, 243, z), (x - side * 152, 200, z + 32), 3.1, metal)
            c.rod((x, 166, z), (x - side * 149, 200, z + 32), 2.3, metal)
            for k in range(12):
                f = k/12
                xx = x-side*f*152
                zz = z+f*32
                h0 = 166+34*f
                h1 = 243-43*f
                c.rod((xx,h0,zz),(xx,h1,zz),.91,IRON)
                c.rod((xx,h0,zz),(xx-side*12.67,h1-3.58,zz+2.67),1.07,metal)
            for h in range(20,244,32):
                circlet(c,x,h,z,5,5,1.1,metal,count=16)
            c.rod(
                (x - side * 140, 200, z + 31), (x - side * 140, 131, z + 31), 0.9, IRON
            )
            lamp(c, x - side * 140, 123, z + 31, hunt)
        for ix in (-1, 0, 1):
            z = ix * 416 + side * 86
            pts = []
            for k in range(33):
                x = -768 + k * 48
                h = 206 - 43 * abs(math.sin(k * math.pi / 16))
                pts.append((x, h, z))
                if k % 2 == 1:
                    c.dot((x,h-3,z),(2.5,4,2.5),wick,material=optics.LIGHT)
                    c.dot((x,h-3,z),(7,8,7),wick,.16,material=optics.LIGHT)
                    pendant(c,x,h-8,z,1.9,hunt)
            curve(c, pts, 0.7, IRON)
    name = "dead-letter-quay" if hunt else "bonded-freight"
    c.write(name)
    district(name,grid,c.lights)
    return name, barriers_for(grid,quay=True)


if __name__ == "__main__":
    walls = dict([carve(False), carve(True)])
    (optics.OUT/"quays.js").write_text(
        "// Generated by doom/arena/quays.py. Wall charts in local coordinates.\n"
        "export const quays = {\n" +
        "".join('  "' + name + '": [\n' + "".join("    "+json.dumps(w)+",\n" for w in values)
                + "  ],\n" for name,values in walls.items()) + "};\n")
