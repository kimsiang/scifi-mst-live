import test from 'node:test';
import assert from 'node:assert/strict';
import { PRINT_PIXELS_PER_MM, withPrintDensity } from '../planner/png.js';

// One white greyscale pixel. The reference chunks include CRCs from zlib.
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==', 'base64');
const screenDensity = Buffer.from('000000097048597300000ec400000ec401952b0e1b', 'hex');
const printDensity = Buffer.from('000000097048597300002e2300002e230178a53f76', 'hex');
const header = image.subarray(0, 33);
const imageData = image.subarray(33);

test('PNG export inserts or replaces density without changing the image bytes', async () => {
  for (const metadata of [Buffer.alloc(0), screenDensity, printDensity]) {
    const png = await withPrintDensity(new Blob([header, metadata, imageData]));
    assert.equal(png.type, 'image/png');
    const result = Buffer.from(await png.arrayBuffer());
    assert.deepEqual(result, Buffer.concat([header, printDensity, imageData]));
    assert.equal(result.readUInt32BE(41), 11811);
    assert.equal(result.readUInt32BE(45), 11811);
    assert.equal(result[49], 1);
  }
  assert.equal(Math.round(297 * PRINT_PIXELS_PER_MM), 3508);
  assert.equal(Math.round(210 * PRINT_PIXELS_PER_MM), 2480);
});

test('PNG export rejects a truncated image instead of reporting success', async () => {
  await assert.rejects(withPrintDensity(new Blob([header, screenDensity])), /incomplete/);
});
