const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const root = path.join(__dirname, "..");
const svgPath = path.join(root, "assets", "icon.svg");
const assets = path.join(root, "assets");

function makeIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  const parts = [header];
  images.forEach(({ size, data }, index) => {
    const entry = 6 + index * 16;
    header[entry] = size === 256 ? 0 : size;
    header[entry + 1] = size === 256 ? 0 : size;
    header[entry + 2] = 0;
    header[entry + 3] = 0;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    parts.push(data);
    offset += data.length;
  });
  return Buffer.concat(parts);
}

function makeIcns(images) {
  const types = { 128: "ic07", 256: "ic08", 512: "ic09", 1024: "ic10" };
  const chunks = images.map(({ size, data }) => {
    const chunk = Buffer.alloc(8);
    chunk.write(types[size], 0, 4, "ascii");
    chunk.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([chunk, data]);
  });
  const total = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const header = Buffer.alloc(8);
  header.write("icns", 0, 4, "ascii");
  header.writeUInt32BE(total, 4);
  return Buffer.concat([header, ...chunks]);
}

(async () => {
  const sizes = [128, 256, 512, 1024];
  const images = [];
  for (const size of sizes) {
    const data = await sharp(svgPath, { density: 144 })
      .resize(size, size)
      .png()
      .toBuffer();
    images.push({ size, data });
  }
  fs.writeFileSync(path.join(assets, "icon.ico"), makeIco(images.filter(x => x.size <= 256)));
  fs.writeFileSync(path.join(assets, "icon.icns"), makeIcns(images));
  console.log("Generated assets/icon.ico and assets/icon.icns from assets/icon.svg");
})().catch(error => {
  console.error(error);
  process.exit(1);
});
