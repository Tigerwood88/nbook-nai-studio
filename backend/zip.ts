const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(buf: Uint8Array): boolean {
    if (buf.length < 8) return false;
    for (let i = 0; i < 8; i += 1) {
        if (buf[i] !== PNG_MAGIC[i]) return false;
    }
    return true;
}

function readU16LE(buf: Uint8Array, offset: number): number {
    return buf[offset]! | (buf[offset + 1]! << 8);
}

function readU32LE(buf: Uint8Array, offset: number): number {
    return (buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16) | (buf[offset + 3]! << 24)) >>> 0;
}

async function inflateRaw(slice: Uint8Array): Promise<Uint8Array> {
    const copy = new Uint8Array(slice.byteLength);
    copy.set(slice);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function extractPngBytes(raw: Uint8Array): Promise<Uint8Array | null> {
    if (isPng(raw)) return raw;
    if (raw.length < 22 || raw[0] !== 0x50 || raw[1] !== 0x4b) return null;

    const minOff = Math.max(0, raw.length - 65557);
    let eocd = -1;
    for (let i = raw.length - 22; i >= minOff; i -= 1) {
        if (raw[i] === 0x50 && raw[i + 1] === 0x4b && raw[i + 2] === 0x05 && raw[i + 3] === 0x06) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) return null;

    const cdCount = readU16LE(raw, eocd + 10);
    let ptr = readU32LE(raw, eocd + 16);

    for (let idx = 0; idx < cdCount; idx += 1) {
        if (ptr + 46 > raw.length) break;
        if (raw[ptr] !== 0x50 || raw[ptr + 1] !== 0x4b || raw[ptr + 2] !== 0x01 || raw[ptr + 3] !== 0x02) break;

        const method = readU16LE(raw, ptr + 10);
        const compressedSize = readU32LE(raw, ptr + 20);
        const nameLen = readU16LE(raw, ptr + 28);
        const extraLen = readU16LE(raw, ptr + 30);
        const commentLen = readU16LE(raw, ptr + 32);
        const localHeaderOffset = readU32LE(raw, ptr + 42);
        const fileName = new TextDecoder().decode(raw.subarray(ptr + 46, ptr + 46 + nameLen));
        ptr += 46 + nameLen + extraLen + commentLen;

        if (!fileName.toLowerCase().endsWith(".png") && cdCount > 1) continue;
        if (localHeaderOffset + 30 > raw.length) continue;
        if (raw[localHeaderOffset] !== 0x50 || raw[localHeaderOffset + 1] !== 0x4b || raw[localHeaderOffset + 2] !== 0x03 || raw[localHeaderOffset + 3] !== 0x04) continue;

        const lNameLen = readU16LE(raw, localHeaderOffset + 26);
        const lExtraLen = readU16LE(raw, localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > raw.length) continue;

        const slice = raw.subarray(dataStart, dataEnd);
        let out: Uint8Array;
        if (method === 0) {
            out = slice;
        } else if (method === 8) {
            out = await inflateRaw(slice);
        } else {
            continue;
        }
        if (isPng(out)) return out;
    }
    return null;
}
