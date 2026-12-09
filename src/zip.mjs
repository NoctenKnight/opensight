import fs from 'node:fs';
import zlib from 'node:zlib';

/**
 * Minimal zero-dependency ZIP reader for extracting XML/media from .docx and .pptx files.
 */
export function readZipEntries(filePath) {
  const buf = fs.readFileSync(filePath);
  // Find End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Invalid ZIP/OOXML archive');

  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entryCount = buf.readUInt16LE(eocd + 10);
  const entries = new Map();

  let ptr = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOff = buf.readUInt32LE(ptr + 42);
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);

    const lfhNameLen = buf.readUInt16LE(localHeaderOff + 26);
    const lfhExtraLen = buf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lfhNameLen + lfhExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);

    entries.set(name, () => {
      if (method === 0) return rawSlice;
      if (method === 8) return zlib.inflateRawSync(rawSlice);
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    });

    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
