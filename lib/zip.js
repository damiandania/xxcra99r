// Minimal ZIP writer (store, no compression). No dependencies.
// Usage: const zip = new ZipWriter(); zip.add('a/b.txt', 'hello' | Uint8Array | ArrayBuffer); const blob = zip.toBlob();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export class ZipWriter {
  constructor() {
    this.files = [];
    this.names = new Set();
    this.enc = new TextEncoder();
  }

  has(name) {
    return this.names.has(name);
  }

  // Returns the name actually used (deduplicated).
  add(name, data) {
    name = name.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
    if (this.names.has(name)) {
      const dot = name.lastIndexOf('.');
      const base = dot > name.lastIndexOf('/') ? name.slice(0, dot) : name;
      const ext = dot > name.lastIndexOf('/') ? name.slice(dot) : '';
      let i = 2;
      while (this.names.has(`${base}-${i}${ext}`)) i++;
      name = `${base}-${i}${ext}`;
    }
    this.names.add(name);
    let bytes;
    if (typeof data === 'string') bytes = this.enc.encode(data);
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else bytes = data;
    this.files.push({ name, bytes, crc: crc32(bytes) });
    return name;
  }

  toBlob() {
    const { time, date } = dosDateTime();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of this.files) {
      const nameBytes = this.enc.encode(f.name);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint16(8, 0, true); // store
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, f.crc, true);
      local.setUint32(18, f.bytes.length, true);
      local.setUint32(22, f.bytes.length, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);
      parts.push(local.buffer, nameBytes, f.bytes);

      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(8, 0x0800, true);
      c.setUint16(10, 0, true);
      c.setUint16(12, time, true);
      c.setUint16(14, date, true);
      c.setUint32(16, f.crc, true);
      c.setUint32(20, f.bytes.length, true);
      c.setUint32(24, f.bytes.length, true);
      c.setUint16(28, nameBytes.length, true);
      c.setUint32(42, offset, true);
      central.push(c.buffer, nameBytes);
      offset += 30 + nameBytes.length + f.bytes.length;
    }
    const centralSize = central.reduce((s, p) => s + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.files.length, true);
    end.setUint16(10, this.files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }
}
