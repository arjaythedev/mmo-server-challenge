"""Regenerate the hand-drawn interface typeface. Requires fontTools locally."""
from pathlib import Path
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

# Rows are hexadecimal bitmasks, from the top down. An eighth and ninth
# row allow the tails of lowercase letters to dip below the baseline.
alphabet = """
0e11111f111111 1e11111e11111e 0f10101010100f 1e11111111111e
1f10101e10101f 1f10101e101010 0f10101711110f 1111111f111111
07020202020207 0701010101110e 11121418141211 1010101010101f
111b1515111111 11191915131311 0e11111111110e 1e11111e101010
0e11111115120d 1e11111e141211 0f10100e01011e 1f040404040404
1111111111110e 11111111110a04 1111111515150a 11110a040a1111
11110a04040404 1f01020408101f
00000e010f110f 10101e1111111e 00000708080807 01010f1111110f
00000e111f100e 0304040e040404 00000f1111110f010e 10101e11111111
01000101010101 010001010101010106 0808090a0c0a09 03010101010101
00001a15151515 00001e11111111 00000e1111110e 00001e1111111e1010
00000f1111110f0101 00000b0c080808 0000070806010e 04040e04040403
0000111111110f 00001111110a04 0000111115150a 0000110a040a11
0000111111110f010e 00000f0102040f
0e11131519110e 02060202020207 0e11010204081f 1e01010e01011e
02060a121f0202 1f10101e01011e 0e10101e11110e 1f010204080808
0e11110e11110e 0e11110f01010e
""".split()
letters = dict(zip("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", alphabet, strict=True))
letters.update({
    " ": "00", ".": "00000000000001", ",": "0000000000000102",
    "·": "00000001000000", ":": "00010000000100", "!": "01010101010001",
    "?": "0e110102040004", "'": "010102", "’": "010102",
    "/": "01010204081010", "-": "0000000f", "–": "0000001f", "—": "0000003f",
    "+": "0004041f040400", "×": "00110a040a1100", "(": "01020202020201", ")": "02010101010102",
    "%": "19190204081313", "&": "0c12140815120d", "#": "000a1f0a1f0a00",
})
names = {ord(c): 'uni%04X' % ord(c) for c in letters}
glyphs, widths = {}, {}
for char, rows in {None:"0f09090909090f", **letters}.items():
    name = names[ord(char)] if char else ".notdef"
    pen = TTGlyphPen(None)
    data = bytes.fromhex(rows)
    w = 2 if char == ' ' else max(data).bit_length()
    for row, bits in enumerate(data):
        x = 0
        while x < w:
            start = x
            while x < w and bits & (1 << (w - 1 - x)):
                x += 1
            if x > start:
                a,b,c = 100*start,100*(6-row),100*x
                pen.moveTo((a,b))
                for point in [(a,b+100),(c,b+100),(c,b)]:
                    pen.lineTo(point)
                pen.closePath()
            x += 1
    glyphs[name] = pen.glyph()
    widths[name] = ((w+1)*100,0)
font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder(list(glyphs))
font.setupCharacterMap(names)
font.setupGlyf(glyphs)
font.setupHorizontalMetrics(widths)
font.setupHorizontalHeader(ascent=800,descent=-200)
font.setupOS2(sTypoAscender=800,sTypoDescender=-200,usWinAscent=800,usWinDescent=200)
font.setupNameTable(dict(familyName='Tern',styleName='Regular',fullName='Tern Regular',psName='Tern-Regular'))
font.setupPost()
font.font.flavor = 'woff'
font.save(Path(__file__).resolve().parents[1]/'web'/'tern.woff')
