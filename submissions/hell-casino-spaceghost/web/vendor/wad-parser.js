// James Randall, MIT. Upstream 85afcdccfcb2779433e12df4b807d776fd7a4eb0. See wad-parser-LICENSE.txt.
class WadParser {
  data;
  header;
  directory = [];
  constructor(buffer) {
    this.data = new DataView(buffer);
    this.header = this.parseHeader();
    this.parseDirectory();
  }
  parseHeader() {
    const identification = this.readString(0, 4);
    const numLumps = this.data.getInt32(4, true);
    const directoryOffset = this.data.getInt32(8, true);
    if (identification !== "IWAD" && identification !== "PWAD") {
      throw new Error(`Invalid WAD identification: ${identification}`);
    }
    return { identification, numLumps, directoryOffset };
  }
  parseDirectory() {
    const { numLumps, directoryOffset } = this.header;
    for (let i = 0; i < numLumps; i++) {
      const entryOffset = directoryOffset + i * 16;
      const offset = this.data.getInt32(entryOffset, true);
      const size = this.data.getInt32(entryOffset + 4, true);
      const name = this.readString(entryOffset + 8, 8).replace(/\0/g, "");
      this.directory.push({ offset, size, name });
    }
  }
  readString(offset, length) {
    let str = "";
    for (let i = 0; i < length; i++) {
      const charCode = this.data.getUint8(offset + i);
      if (charCode === 0) break;
      str += String.fromCharCode(charCode);
    }
    return str;
  }
  getLumpByName(name) {
    return this.directory.find((lump) => lump.name === name);
  }
  getLumpIndex(name) {
    return this.directory.findIndex((lump) => lump.name === name);
  }
  getLumpData(lump) {
    return new DataView(this.data.buffer, lump.offset, lump.size);
  }
  getDirectory() {
    return this.directory;
  }
  // Get list of all levels in the WAD (E#M# or MAP##)
  getLevelNames() {
    const levels = [];
    for (const lump of this.directory) {
      if (/^E\dM\d$/.test(lump.name)) {
        levels.push(lump.name);
      }
      if (/^MAP\d\d$/.test(lump.name)) {
        levels.push(lump.name);
      }
    }
    return levels;
  }
  // Parse a complete level
  parseLevel(levelName) {
    const levelIndex = this.getLumpIndex(levelName);
    if (levelIndex === -1) {
      throw new Error(`Level ${levelName} not found`);
    }
    const getLumpAfterLevel = (name) => {
      for (let i = levelIndex + 1; i < this.directory.length && i < levelIndex + 12; i++) {
        if (this.directory[i].name === name) {
          return this.directory[i];
        }
      }
      return void 0;
    };
    const verticesLump = getLumpAfterLevel("VERTEXES");
    const linedefsLump = getLumpAfterLevel("LINEDEFS");
    const sidedefsLump = getLumpAfterLevel("SIDEDEFS");
    const sectorsLump = getLumpAfterLevel("SECTORS");
    const thingsLump = getLumpAfterLevel("THINGS");
    const subsectorsLump = getLumpAfterLevel("SSECTORS");
    const segsLump = getLumpAfterLevel("SEGS");
    if (!verticesLump || !linedefsLump || !sidedefsLump || !sectorsLump) {
      throw new Error(`Missing required lumps for level ${levelName}`);
    }
    return {
      name: levelName,
      vertices: this.parseVertices(verticesLump),
      linedefs: this.parseLinedefs(linedefsLump),
      sidedefs: this.parseSidedefs(sidedefsLump),
      sectors: this.parseSectors(sectorsLump),
      things: thingsLump ? this.parseThings(thingsLump) : [],
      subsectors: subsectorsLump ? this.parseSubsectors(subsectorsLump) : [],
      segs: segsLump ? this.parseSegs(segsLump) : []
    };
  }
  parseVertices(lump) {
    const data = this.getLumpData(lump);
    const vertices = [];
    const count = lump.size / 4;
    for (let i = 0; i < count; i++) {
      const x = data.getInt16(i * 4, true);
      const y = data.getInt16(i * 4 + 2, true);
      vertices.push({ x, y });
    }
    return vertices;
  }
  parseLinedefs(lump) {
    const data = this.getLumpData(lump);
    const linedefs = [];
    const count = lump.size / 14;
    for (let i = 0; i < count; i++) {
      const offset = i * 14;
      linedefs.push({
        startVertex: data.getUint16(offset, true),
        endVertex: data.getUint16(offset + 2, true),
        flags: data.getUint16(offset + 4, true),
        specialType: data.getUint16(offset + 6, true),
        sectorTag: data.getUint16(offset + 8, true),
        rightSidedef: data.getInt16(offset + 10, true),
        leftSidedef: data.getInt16(offset + 12, true)
      });
    }
    return linedefs;
  }
  parseSidedefs(lump) {
    const data = this.getLumpData(lump);
    const sidedefs = [];
    const count = lump.size / 30;
    for (let i = 0; i < count; i++) {
      const offset = i * 30;
      sidedefs.push({
        xOffset: data.getInt16(offset, true),
        yOffset: data.getInt16(offset + 2, true),
        upperTexture: this.readStringFromData(data, offset + 4, 8),
        lowerTexture: this.readStringFromData(data, offset + 12, 8),
        middleTexture: this.readStringFromData(data, offset + 20, 8),
        sector: data.getUint16(offset + 28, true)
      });
    }
    return sidedefs;
  }
  parseSectors(lump) {
    const data = this.getLumpData(lump);
    const sectors = [];
    const count = lump.size / 26;
    for (let i = 0; i < count; i++) {
      const offset = i * 26;
      sectors.push({
        floorHeight: data.getInt16(offset, true),
        ceilingHeight: data.getInt16(offset + 2, true),
        floorTexture: this.readStringFromData(data, offset + 4, 8),
        ceilingTexture: this.readStringFromData(data, offset + 12, 8),
        lightLevel: data.getUint16(offset + 20, true),
        specialType: data.getUint16(offset + 22, true),
        tag: data.getUint16(offset + 24, true)
      });
    }
    return sectors;
  }
  parseThings(lump) {
    const data = this.getLumpData(lump);
    const things = [];
    const count = lump.size / 10;
    for (let i = 0; i < count; i++) {
      const offset = i * 10;
      things.push({
        x: data.getInt16(offset, true),
        y: data.getInt16(offset + 2, true),
        angle: data.getUint16(offset + 4, true),
        type: data.getUint16(offset + 6, true),
        flags: data.getUint16(offset + 8, true)
      });
    }
    return things;
  }
  parseSubsectors(lump) {
    const data = this.getLumpData(lump);
    const subsectors = [];
    const count = lump.size / 4;
    for (let i = 0; i < count; i++) {
      const offset = i * 4;
      subsectors.push({
        segCount: data.getUint16(offset, true),
        firstSeg: data.getUint16(offset + 2, true)
      });
    }
    return subsectors;
  }
  parseSegs(lump) {
    const data = this.getLumpData(lump);
    const segs = [];
    const count = lump.size / 12;
    for (let i = 0; i < count; i++) {
      const offset = i * 12;
      segs.push({
        startVertex: data.getUint16(offset, true),
        endVertex: data.getUint16(offset + 2, true),
        angle: data.getInt16(offset + 4, true),
        linedef: data.getUint16(offset + 6, true),
        direction: data.getUint16(offset + 8, true),
        offset: data.getInt16(offset + 10, true)
      });
    }
    return segs;
  }
  readStringFromData(data, offset, length) {
    let str = "";
    for (let i = 0; i < length; i++) {
      const charCode = data.getUint8(offset + i);
      if (charCode === 0) break;
      str += String.fromCharCode(charCode);
    }
    return str;
  }
}
export {
  WadParser
};
