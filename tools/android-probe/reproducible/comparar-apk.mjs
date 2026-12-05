// Compares two APKs entry by entry, ignoring the signature: it answers "does this signed APK
// hold exactly the code that this source builds?". No dependencies: only node:zlib and node:crypto.
//
//   node comparar-apk.mjs <a.apk> <b.apk>     compares the two
//   node comparar-apk.mjs --huella <a.apk>    prints the fingerprint of one
//
// Why entry by entry and not the hash of the whole file: signing an APK inserts an "APK Signing
// Block" between the entries and the central directory (scheme v2/v3), so two APKs with exactly
// the same content differ as files as soon as one is signed, or signed with another key. What
// does NOT change is each entry's content. The fingerprint below is the hash of the list of
// entries and their contents, so it is the same before and after signing, and with any key.
//
// What it does not do: say whether the APK is signed by the right key. For that:
//   apksigner verify --print-certs <apk>        (Android build-tools)
// and compare the certificate's SHA-256 with APP_SIGNATURE_DIGESTS_B64 (tools/registro/common.mjs).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

// Entries that hold the v1 (JAR) signature: they are the signature, not the code.
const SIGNATURE = /^META-INF\/(MANIFEST\.MF|[^/]+\.(SF|RSA|DSA|EC))$/;

/** Entries of a zip: [{ name, size, crc32, sha256 }], sorted by name. No zip64. */
export function entries(buf) {
  // End of central directory: the last 22 bytes, plus a comment of up to 64 KB.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw new Error('zip64 is not supported by this tool');
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error(`central directory entry ${i} is malformed`);
    const method = buf.readUInt16LE(off + 10);
    const crc32 = buf.readUInt32LE(off + 16);
    const compSize = buf.readUInt32LE(off + 20);
    const size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    if (compSize === 0xffffffff || size === 0xffffffff || localOff === 0xffffffff) throw new Error(`entry ${name}: zip64 is not supported by this tool`);
    // The local header repeats the name and has its own extra field, of another length.
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`entry ${name}: malformed local header`);
    const dataOff = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    const raw = buf.subarray(dataOff, dataOff + compSize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error(`entry ${name}: compression method ${method} is not supported by this tool`);
    if (data.length !== size) throw new Error(`entry ${name}: unexpected size`);
    out.push({ name, size, crc32, sha256: createHash('sha256').update(data).digest('hex') });
    off += 46 + nameLen + extraLen + commentLen;
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

/** The entries that are code (the signature ones are left out). */
export const code = (list) => list.filter((e) => !SIGNATURE.test(e.name));

/**
 * The fingerprint of an APK's content: SHA-256 of "<name> <sha256 of the entry>" for every code
 * entry, in order. The same before and after signing, and whoever signs it.
 */
export function fingerprint(list) {
  const h = createHash('sha256');
  for (const e of code(list)) h.update(`${e.name} ${e.sha256}\n`);
  return h.digest('hex');
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const huella = args.includes('--huella');
  const files = args.filter((a) => !a.startsWith('--'));
  if (!files.length || (!huella && files.length !== 2)) {
    console.error('usage: node comparar-apk.mjs <a.apk> <b.apk>   |   node comparar-apk.mjs --huella <apk>');
    process.exit(2);
  }
  if (huella) {
    for (const f of files) {
      const list = entries(readFileSync(f));
      console.log(`${fingerprint(list)}  ${f}  (${code(list).length} entries)`);
    }
    process.exit(0);
  }
  const [a, b] = files.map((f) => code(entries(readFileSync(f))));
  const byName = (l) => new Map(l.map((e) => [e.name, e]));
  const A = byName(a), B = byName(b);
  const onlyA = a.filter((e) => !B.has(e.name));
  const onlyB = b.filter((e) => !A.has(e.name));
  const differ = a.filter((e) => B.has(e.name) && B.get(e.name).sha256 !== e.sha256);
  const show = (list, what) => {
    if (!list.length) return;
    console.log(`\n${what} (${list.length}):`);
    for (const e of list.slice(0, 40)) console.log(`  ${e.name}${e.size !== undefined ? ` (${e.size} bytes)` : ''}`);
    if (list.length > 40) console.log(`  …and ${list.length - 40} more`);
  };
  console.log(`${files[0]}: ${a.length} entries, fingerprint ${fingerprint(a)}`);
  console.log(`${files[1]}: ${b.length} entries, fingerprint ${fingerprint(b)}`);
  show(onlyA, `Only in ${files[0]}`);
  show(onlyB, `Only in ${files[1]}`);
  show(differ, 'Same name, different content');
  const same = !onlyA.length && !onlyB.length && !differ.length;
  console.log(same
    ? '\nIDENTICAL: the two APKs hold exactly the same content. One of them being signed (or signed with another key) changes nothing here.'
    : `\nDIFFERENT: ${onlyA.length + onlyB.length} entries on one side only, ${differ.length} with different content.`);
  process.exit(same ? 0 : 1);
}
