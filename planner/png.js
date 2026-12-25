export const PRINT_PIXELS_PER_MM = 300 / 25.4;

function densityChunk() {
  const pixelsPerMetre = Math.round(PRINT_PIXELS_PER_MM * 1000);
  const bytes = new Uint8Array(21);
  const fields = new DataView(bytes.buffer);
  fields.setUint32(0, 9);
  bytes.set(new TextEncoder().encode('pHYs'), 4);
  fields.setUint32(8, pixelsPerMetre);
  fields.setUint32(12, pixelsPerMetre);
  fields.setUint8(16, 1); // Unit is metres.

  // PNG uses CRC-32 over the chunk type and data, excluding the length.
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(4, 17)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  fields.setUint32(17, ~crc);
  return bytes;
}

// Canvas encoders may omit density or record 96 ppi. Replace that chunk
// before the first IDAT, reading only headers even for multi-sheet drawings.
export async function withPrintDensity(png) {
  const decoder = new TextDecoder();
  const parts = [];
  let start = 0;
  let offset = 8; // Skip the PNG signature.
  while (offset + 12 <= png.size) {
    const header = await png.slice(offset, offset + 8).arrayBuffer();
    const type = decoder.decode(new Uint8Array(header, 4));
    const next = offset + 12 + new DataView(header).getUint32(0);
    if (next > png.size) break;
    if (type === 'pHYs') {
      parts.push(png.slice(start, offset));
      start = next;
    }
    if (type === 'IDAT') {
      parts.push(png.slice(start, offset), densityChunk(), png.slice(offset));
      return new Blob(parts, {type:'image/png'});
    }
    offset = next;
  }
  throw new Error('PNG image data is incomplete. Download SVG or print to PDF.');
}
