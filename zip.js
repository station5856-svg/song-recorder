// 아주 작은 ZIP 쓰기/읽기 (WAV는 압축해도 거의 줄지 않아 압축 없이 묶는다)

const TABLE = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(ms) {
  const d = new Date(ms);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// files: [{ name, blob, time }] → ZIP Blob
export async function makeZip(files) {
  const enc = new TextEncoder();
  const body = [], central = [];
  let offset = 0, centralSize = 0;
  for (const { name, blob, time } of files) {
    const nm = enc.encode(name);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const dt = dosTime(time || Date.now());
    // 로컬 헤더와 목록(central) 헤더가 함께 쓰는 26바이트
    const common = (v, o) => {
      v.setUint16(o, 20, true);
      v.setUint16(o + 2, 0x0800, true);   // 파일 이름 UTF-8
      v.setUint16(o + 4, 0, true);        // 압축 안 함
      v.setUint16(o + 6, dt.time, true);
      v.setUint16(o + 8, dt.date, true);
      v.setUint32(o + 10, crc, true);
      v.setUint32(o + 14, blob.size, true);
      v.setUint32(o + 18, blob.size, true);
      v.setUint16(o + 22, nm.length, true);
      v.setUint16(o + 24, 0, true);
    };
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    common(lh, 4);
    body.push(lh.buffer, nm, blob);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    common(ch, 6);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, nm);

    offset += 30 + nm.length + blob.size;
    centralSize += 46 + nm.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...body, ...central, end.buffer], { type: 'application/zip' });
}

// ZIP Blob → Map(이름 → 내용을 꺼내는 함수). 윈도우에서 다시 압축한 ZIP도 읽는다.
export async function readZip(blob) {
  const bad = () => new Error('ZIP 파일이 아니거나 손상됐어요');
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw bad();
  const count = tail.getUint16(e + 10, true), size = tail.getUint32(e + 12, true), start = tail.getUint32(e + 16, true);
  const cd = new DataView(await blob.slice(start, start + size).arrayBuffer());
  const dec = new TextDecoder('utf-8', { fatal: true });
  const out = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) throw bad();
    const method = cd.getUint16(p + 10, true), crc = cd.getUint32(p + 16, true), csize = cd.getUint32(p + 20, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    const at = cd.getUint32(p + 42, true);
    const nb = new Uint8Array(cd.buffer, p + 46, nl);
    let name;
    // 한글 윈도우에서 압축하면 이름이 UTF-8이 아니라 CP949일 수 있다
    try { name = dec.decode(nb); } catch (err) { name = new TextDecoder('euc-kr').decode(nb); }
    out.set(name.replace(/\\/g, '/'), async () => {
      const lh = new DataView(await blob.slice(at, at + 30).arrayBuffer());
      if (lh.byteLength < 30 || lh.getUint32(0, true) !== 0x04034b50) throw bad();
      const from = at + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
      const raw = blob.slice(from, from + csize);
      let data;
      if (method === 0) data = await raw.arrayBuffer();
      else if (method === 8 && window.DecompressionStream) data = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      else throw new Error('읽을 수 없는 압축 방식이에요');
      if (crc32(new Uint8Array(data)) !== crc) throw bad();
      return data;
    });
    p += 46 + nl + xl + cl;
  }
  return out;
}
