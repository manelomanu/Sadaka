// Text that comes from strangers (records anyone can publish, recipients' payment servers)
// is never printed raw: control characters, terminal escape sequences and text-direction
// tricks are replaced and the length is capped. Otherwise a record could draw fake lines
// (a green tick and "verified") on the donor's screen.
//
// Code point ranges, written as numbers so this file itself contains no invisible characters:
// C0 controls, DEL + C1 controls, zero-width and direction marks, line/paragraph separators
// and direction overrides, invisible operators and direction isolates, byte-order mark.
const RANGES = [[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]];
const hex = (n) => '\\u{' + n.toString(16) + '}';
const UNSAFE = new RegExp('[' + RANGES.map(([a, b]) => hex(a) + '-' + hex(b)).join('') + ']', 'gu');
export const show = (v, max = 300) => String(v).replace(UNSAFE, '?').slice(0, max);
