"""Original indexed flat and wall artwork for the native Doom map."""
import struct
GLYPHS = {
 'A':('01110','10001','11111','10001','10001'),'C':('01111','10000','10000','10000','01111'),
 'D':('11110','10001','10001','10001','11110'),'E':('11111','10000','11110','10000','11111'),
 'F':('11111','10000','11110','10000','10000'),'H':('10001','10001','11111','10001','10001'),
 'I':('11111','00100','00100','00100','11111'),'K':('10001','10010','11100','10010','10001'),
 'L':('10000','10000','10000','10000','11111'),'M':('10001','11011','10101','10001','10001'),
 'N':('10001','11001','10101','10011','10001'),'O':('01110','10001','10001','10001','01110'),
 'P':('11110','10001','11110','10000','10000'),'R':('11110','10001','11110','10010','10001'),
 'S':('01111','10000','01110','00001','11110'),'T':('11111','00100','00100','00100','00100'),
 'V':('10001','10001','10001','01010','00100'),' ':('00000',)*5,
}
def flat(key):
    pixels=bytearray()
    for y in range(64):
        for x in range(64):
            grain=(x*29+y*71+x*y*3)%7
            if key=='HCPLANK':
                color=15 if y%16==0 or (x+y//16*19)%64==0 else (73 if grain==0 else 74 if grain<4 else 75)
            elif key=='HCBRASS':color=64+(grain%4)
            else:color=(122 if key=='HCFELT' else 178)+(grain%3)
            pixels.append(color)
    return pixels

def panel(label,field):
    w,h=128,128
    pixels=bytearray(w*h)
    for y in range(h):
        for x in range(w):
            color=73 + ((x//4 + (x*y//211))%5)
            if x in (0,1,125,126) or y in (0,1,94,95,124):color=64
            if 14<=x<114 and 16<=y<54:
                color=57 if x in (14,113) or y in (16,53) else field
            if 18<=x<110 and 60<=y<87:
                color=15 if x in (18,109) or y in (60,86) else 76+(x//12%2)
            if y>96 and x%32 in (0,1):color=15
            pixels[y*w+x]=color
    lines=label.split('|')
    for row,line in enumerate(lines):
        start=(w-(len(line)*6-1)*2)//2;top=23+row*15 if len(lines)>1 else 30
        for i,ch in enumerate(line):
            for yy,bits in enumerate(GLYPHS[ch]):
                for xx,bit in enumerate(bits):
                    if bit=='1':
                        for j in range(2):
                            k=(top+yy*2+j)*w+start+i*12+xx*2;pixels[k:k+2]=bytes([52,52])
    # Classic Doom picture columns, each with one opaque post and a terminator.
    data=bytearray(8+4*w);struct.pack_into('<hhhh',data,0,w,h,0,0)
    for x in range(w):
        struct.pack_into('<I',data,8+x*4,len(data));data.extend((0,h,0))
        data.extend(pixels[y*w+x] for y in range(h));data.extend((0,255))
    return bytes(data)

def table_apron(leather):
    p = Picture(128, 128)
    for y in range(128):
        band = y % 32
        for x in range(128):
            seam = (x + band) % 16 == 0 or (x - band) % 16 == 0
            if band < 3:
                ink = (69, 163, 68)[band]
            elif band < 19:
                ink = leather + (2 if seam else (x * 7 + y * 17) % 11 == 0)
            else:
                ink = 73 + (x // 23 + y // 3 + (x * y // 211)) % 4
            p.rows[y][x] = ink
        if band == 11:
            for x in range(11, 128, 16):
                p.rect(x, y, 2, 1, 163)
    return p.patch()


def wall_lumps():
    # Stock Doom II patch names preserve the IWAD's PNAMES table.
    return [
        ('P_START', b''), ('WALL52_1', panel('HELL|CASINO', 125)),
        ('WALL53_1', table_apron(123)), ('WALL54_1', table_apron(181)),
        ('WALL55_1', panel('MIRROR', 155)), ('P_END', b''),
    ]

# Doom picture posts keep the background transparent around actors and cards.
class Picture:
    def __init__(self, width, height, color=None):
        self.w, self.h = width, height
        self.rows = [[color for _ in range(width)] for _ in range(height)]

    def rect(self,x,y,w,h,color):
        for j in range(max(0,y),min(self.h,y+h)):
            for i in range(max(0,x),min(self.w,x+w)):
                self.rows[j][i]=color

    def polygon(self, points, color):
        for y in range(max(0,min(p[1] for p in points)),min(self.h,max(p[1] for p in points)+1)):
            yy=y+0.5
            intersections=[]
            for (x0,y0),(x1,y1) in zip(points, points[1:]+points[:1]):
                if min(y0,y1)<=yy<max(y0,y1):
                    intersections.append(x0+(yy-y0)*(x1-x0)/(y1-y0))
            intersections.sort()
            for a,b in zip(intersections[::2],intersections[1::2]):
                self.rect(round(a),y,round(b)-round(a),1,color)

    def word(self,text,x,y,color,scale=1):
        for i,ch in enumerate(text):
            for j,row in enumerate(GLYPHS[ch]):
                for k,bit in enumerate(row):
                    if bit=='1': self.rect(x+(6*i+k)*scale,y+j*scale,scale,scale,color)

    def patch(self,left=0,top=0):
        data=bytearray(8+4*self.w)
        struct.pack_into('<hhhh',data,0,self.w,self.h,left,top)
        for x in range(self.w):
            struct.pack_into('<I',data,8+4*x,len(data))
            y=0
            while y<self.h:
                if self.rows[y][x] is None: y+=1;continue
                start=y
                while y<self.h and self.rows[y][x] is not None and y-start<254:y+=1
                data.extend((start,y-start,0))
                data.extend(self.rows[j][x] for j in range(start,y));data.append(0)
            data.append(255)
        return bytes(data)

GLYPHS.update({
    'B':('11110','10001','11110','10001','11110'),'G':('01111','10000','10111','10001','01111'),
    'J':('00111','00010','00010','10010','01100'),'Q':('01110','10001','10001','10011','01111'),
    'U':('10001','10001','10001','10001','01110'),'W':('10001','10001','10101','10101','01010'),
    'Y':('10001','01010','00100','00100','00100'),'2':('01110','10001','00010','00100','11111'),
    '3':('11110','00001','01110','00001','11110'),'4':('10010','10010','11111','00010','00010'),
    '5':('11111','10000','11110','00001','11110'),'6':('01111','10000','11110','10001','01110'),
    '7':('11111','00010','00100','01000','01000'),'8':('01110','10001','01110','10001','01110'),
    '9':('01110','10001','01111','00001','11110'),'0':('01110','10011','10101','11001','01110'),
})

def host():
    p=Picture(68,83)
    # Evening coat, satin lapels and a half-turned arm proffering an ace.
    p.polygon([(12,77),(17,44),(22,38),(45,37),(54,44),(55,71),(48,68),(49,80),(40,85),(33,68),(27,81)],6)
    p.polygon([(18,74),(21,46),(28,39),(34,51),(44,38),(51,44),(48,71),(39,66),(27,70)],37)
    p.polygon([(21,41),(29,38),(34,53),(26,49),(28,54),(22,60)],36)
    p.polygon([(47,40),(41,38),(34,54),(41,51),(39,56),(47,52)],31)
    p.polygon([(29,39),(34,43),(39,38),(37,52),(34,58)],86)
    p.rect(26,60,17,2,68);p.rect(31,58,6,4,163)
    p.rect(29,71,4,10,107);p.rect(42,71,4,10,107)
    p.rect(25,79,9,3,5);p.rect(40,79,12,3,5)
    # Black widow's peak, bone-white cheek, red gaze and two distinct ivory fangs.
    p.polygon([(22,16),(26,9),(38,7),(45,13),(46,23),(41,34),(35,40),(28,36),(23,28)],6)
    p.polygon([(25,17),(33,20),(38,15),(43,17),(42,28),(37,36),(32,37),(26,30)],128)
    p.polygon([(37,19),(42,17),(41,28),(36,36),(38,29)],95)
    p.rect(26,22,6,2,5);p.rect(36,22,6,2,5);p.rect(29,23,2,1,176);p.rect(37,23,2,1,176)
    p.rect(32,29,8,2,36);p.rect(32,30,2,3,82);p.rect(38,30,1,3,82)
    p.polygon([(18,45),(13,48),(8,52),(4,48),(1,51),(8,62),(15,60),(24,52)],37)
    p.polygon([(3,48),(1,43),(3,40),(7,45),(12,43),(12,47),(8,51)],128)
    p.polygon([(4,43),(0,36),(6,32),(12,40)],52);p.rect(4,36,3,3,32)
    p.rect(45,50,4,2,162)
    return p.patch(34,82)

def river_sky():
    p=Picture(256,128,109)
    for y in range(128): p.rect(0,y,256,1,[106,107,108,109,110,111][min(5,y//17)])
    for x in range(256):
        if (x*79)%37<4:p.rect(x,(x*x*13+7)%50,1,1,95)
    # A low harvest moon and its broken reflection on the Mississippi.
    for y in range(10,40):
        for x in range(41,71):
            if (x-56)**2+(y-25)**2<195:p.rect(x,y,1,1,128 if (x*13+y*7)%17<2 else 52)
    for x in range(1,256,19):
        h=15+(x*83)%34;y=78-h
        p.rect(x, y, 2, h,6)
        p.polygon([(x+1,y-5),(x-6,y+17),(x-3,y+15),(x-9,y+28),(x+9,y+25),(x+5,y+15),(x+7,y+16)],6)
    p.rect(0,77,256,3,6)
    for y in range(81,128):
        for x in range(256):
            if (x//(3+y%5)+y*11)%19==0:p.rect(x,y,1,1,102 if abs(x-55)<(y-79)//3 else 108)
    return p.patch()

def cabin(window):
    p=Picture(128,128,15)
    for x in range(128):
        for y in range(128):
            p.rows[y][x]=[76,75,74,75,76,75][(x//4+(x*y)//1973)%6] if x%22>1 else 15
    if window:
        p.rect(8,10,112,76,67);p.rect(11,13,106,70,108)
        for x in range(13,116):
            y=59-(x*29%17);p.rect(x,y,1,81-y,6)
        p.polygon([(11,13),(39,13),(29,47),(21,72),(11,81)],36)
        p.polygon([(117,13),(90,13),(97,46),(107,72),(117,81)],37)
        p.rect(22,46,8,2,163);p.rect(98,46,8,2,163)
        p.rect(62,13,3,70,69);p.rect(12,51,104,2,67)
    else:
        p.rect(13,13,102,68,68);p.rect(16,16,96,62,36);p.rect(19,19,90,56,37)
        p.word('WELCOME',43,27,162);p.word('DARLIN',46,39,52);p.word('STAY AWHILE',32,57,128)
    for y in (2,89,94,121):p.rect(0,y,128,2,68)
    for x in range(8,127,31):p.rect(x,99,24,15,15);p.rect(x+2,101,20,12,75)
    return p.patch()

def cards():
    shapes = [('01110','01110','11111','01110','00100'),
              ('00100','01110','11111','01110','00100'),
              ('01010','11111','11111','01110','00100'),
              ('00100','01110','11111','01110','00100')]
    result=[]
    for card in range(53):
        p=Picture(20,27)
        p.rect(1,0,18,27,68);p.rect(0,1,20,25,68);p.rect(1,1,18,25,52 if card<52 else 36)
        if card==52:
            for y in range(2,25):
                for x in range(2,18):
                    if (x+y)%5==0 or (x-y)%5==0:p.rect(x,y,1,1,67)
        else:
            rank='23456789TJQKA'[card%13];suit=card//13;ink=35 if suit in (1,2) else 6
            p.word(rank,3,3,ink)
            for y,bits in enumerate(shapes[suit]):
                for x,v in enumerate(bits):
                    if v=='1':p.rect(5+2*x,12+2*y,2,2,ink)
            if suit in (0,3):p.rect(9,20,2,3,ink)
        result.append((f'HCC{card:02d}',p.patch()))
    return result
