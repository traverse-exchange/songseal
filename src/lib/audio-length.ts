/**
 * Counts the sound a compressed file really holds. The length in its header can be wrong or a lie,
 * and the browser decodes everything there is, which can take many gigabytes and end the page.
 */
export interface SongLength {
  seconds: number;
  /** Samples of one channel, at the file's own rate. */
  frames: number;
}

/** More pieces than any song that fits. Looking through more would freeze the window. */
const MAX_PIECES = 20_000_000;

class Tally implements SongLength {
  seconds = 0;
  frames = 0;
  private pieces = 0;

  constructor(private readonly tooLong: (length: SongLength) => boolean) {}

  add(frames: number, rate: number, times = 1): void {
    this.frames += frames * times;
    this.seconds += (frames * times) / (rate || 1);
  }

  /** False once the answer is known to be "too long", so the rest need not be read. */
  next(): boolean {
    if (++this.pieces > MAX_PIECES) this.frames = this.seconds = Infinity;
    return !this.tooLong(this);
  }
}

type Packets = (packet: Uint8Array, times?: number) => void;

const text = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
/** A number of `size` bytes, the largest first. Bytes past the end count as zero. */
const number = (bytes: Uint8Array, at: number, size: number) => {
  let value = 0;
  for (let i = at; i < at + size; i++) value = value * 256 + (bytes[i] ?? 0);
  return value;
};

/** Null for a kind of file not listed here. Stops counting as soon as `tooLong` says so. */
export function measureSong(file: Uint8Array, tooLong: (length: SongLength) => boolean): SongLength | null {
  const bytes = skipTags(file);
  const tally = new Tally(tooLong);
  let known = false;
  if (text(bytes, 0, 4) === "fLaC") known = countFlac(bytes, tally);
  else if (text(bytes, 0, 4) === "OggS") known = countOgg(bytes, tally);
  else if (text(bytes, 4, 8) === "ftyp") known = countMp4(bytes, tally);
  else if (text(bytes, 0, 4) === "\x1a\x45\xdf\xa3") known = countWebm(bytes, tally);
  else if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) known = countMpeg(bytes, tally);
  return known ? { seconds: tally.seconds, frames: tally.frames } : null;
}

/** Skips ID3 tags, and the empty space some MP3 files start with. */
export function skipTags(file: Uint8Array): Uint8Array {
  let bytes = file;
  for (let tags = 0; tags < 16; tags++) {
    if (text(bytes, 0, 3) === "ID3") {
      // Four bytes of seven bits each give the size.
      const size = 10 + [6, 7, 8, 9].reduce((total, at) => total * 128 + (bytes[at]! & 127), 0);
      bytes = bytes.subarray(size);
    } else if (bytes[0] === 0) {
      // Reading on through a huge file would freeze the window.
      const first = bytes.subarray(0, 8 * 1024 * 1024).findIndex((byte) => byte !== 0);
      if (bytes[first] !== 0xff && bytes[first] !== 0x49) return bytes;
      bytes = bytes.subarray(first);
    } else return bytes;
  }
  return bytes.subarray(bytes.length);
}

const MPEG_RATES = [44_100, 48_000, 32_000];
const AAC_RATES = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000, 7_350];
/** Thousands of bits a second, by layer, for MPEG 1 and then for MPEG 2. */
const BIT_RATES = [
  [
    [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  ],
  [
    [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  ],
] as const;

/** MP3 and its older relatives, and raw AAC. Every frame says how long it is. */
function countMpeg(bytes: Uint8Array, tally: Tally): boolean {
  for (let at = bytes.indexOf(0xff); at >= 0 && at + 4 <= bytes.length && tally.next(); ) {
    const size = mpegFrame(bytes, at, tally);
    at = bytes.indexOf(0xff, at + Math.max(size, 1));
  }
  return true;
}

/** Adds the frame that starts here and gives its size, or 0 if none does. */
function mpegFrame(bytes: Uint8Array, at: number, tally: Tally): number {
  const [second, third] = [bytes[at + 1]!, bytes[at + 2]!];
  if ((second & 0xf6) === 0xf0) {
    const rate = AAC_RATES[(third >> 2) & 15];
    const size = ((bytes[at + 3]! & 3) << 11) | ((bytes[at + 4] ?? 0) << 3) | ((bytes[at + 5] ?? 0) >> 5);
    if (!rate || size < 7) return 0;
    tally.add(1024 * (((bytes[at + 6] ?? 0) & 3) + 1), rate);
    return size;
  }
  const version = (second >> 3) & 3;
  const layer = 4 - ((second >> 1) & 3);
  const baseRate = MPEG_RATES[(third >> 2) & 3];
  if ((second & 0xe0) !== 0xe0 || version === 1 || layer === 4 || !baseRate || third >> 4 === 15) return 0;
  const older = version !== 3;
  const rate = baseRate / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const frames = layer === 1 ? 384 : layer === 3 && older ? 576 : 1152;
  tally.add(frames, rate);
  // A frame can leave its bit rate out. Its size is then unknown, so look for the next one from here.
  const bits = third >> 4 ? BIT_RATES[older ? 1 : 0]![layer - 1]![(third >> 4) - 1]! * 1000 : 0;
  const padding = (third >> 1) & 1;
  if (layer === 1) return (Math.floor((12 * bits) / rate) + padding) * 4;
  return Math.floor(((frames / 8) * bits) / rate) + padding;
}

const FLAC_RATES = [88_200, 176_400, 192_000, 8_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000];

function countFlac(bytes: Uint8Array, tally: Tally): boolean {
  flacPackets(flacRate(bytes, 8), tally)(bytes.subarray(42));
  return true;
}

/** The sample rate in the description of the whole song, which starts at `at`. */
function flacRate(bytes: Uint8Array, at: number): number {
  return number(bytes, at + 10, 3) >> 4;
}

/** FLAC frames do not say how many bytes they take, but their headers carry a check value of their own. */
function flacPackets(songRate: number, tally: Tally): Packets {
  return (bytes) => {
    for (let at = bytes.indexOf(0xff); at >= 0 && at + 6 <= bytes.length && tally.next(); at = bytes.indexOf(0xff, at + 1)) {
      if ((bytes[at + 1]! & 0xfe) !== 0xf8) continue;
      const block = bytes[at + 2]! >> 4;
      const rateCode = bytes[at + 2]! & 15;
      if (block === 0 || rateCode === 15) continue;
      // The frame's number, written the way UTF-8 writes a character.
      const lead = Math.clz32(~(bytes[at + 4]! << 24));
      let end = at + 4 + Math.max(lead, 1);
      const read = (size: number) => number(bytes, (end += size) - size, size);
      let frames = block === 1 ? 192 : block < 6 ? 576 << (block - 2) : 256 << (block - 8);
      if (block === 6 || block === 7) frames = read(block - 5) + 1;
      let rate = FLAC_RATES[rateCode - 1] ?? songRate;
      if (rateCode === 12) rate = read(1) * 1000;
      if (rateCode === 13) rate = read(2);
      if (rateCode === 14) rate = read(2) * 10;
      if (crc8(bytes, at, end) === bytes[end]) tally.add(frames, rate);
    }
  };
}

function crc8(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let at = start; at < end; at++) {
    crc ^= bytes[at]!;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 7) & 0xff : crc << 1;
  }
  return crc;
}

function opusPackets(tally: Tally): Packets {
  return (packet, times = 1) => {
    const kind = packet[0]! >> 3;
    const frames =
      kind < 12 ? [480, 960, 1920, 2880][kind & 3]! : kind < 16 ? [480, 960][kind & 1]! : 120 << (kind & 3);
    const code = packet[0]! & 3;
    const count = code === 0 ? 1 : code < 3 ? 2 : (packet[1] ?? 0) & 63;
    // No packet may hold more than 120 ms.
    tally.add(Math.min(frames * count, 5760), 48_000, times);
  };
}

/** Each Vorbis packet names a mode, and the setup header says whether that mode is long or short. */
function vorbisPackets(identity: Uint8Array, setup: Uint8Array, tally: Tally): Packets {
  const rate = number(identity.slice(12, 16).reverse(), 0, 4);
  const sizes = [1 << (identity[28]! & 15), 1 << (identity[28]! >> 4)];
  const modes = vorbisModes(setup);
  const bits = 32 - Math.clz32(modes.length - 1);
  return (packet, times = 1) => {
    const mode = (packet[0]! >> 1) & ((1 << bits) - 1);
    // An unclear setup header counts as long, which can only make the song look longer.
    tally.add(sizes[modes[mode] ?? 1]! / 2, rate, times);
  };
}

/** Whether each mode is long. The modes are the last thing in the header, so this reads from its end. */
function vorbisModes(setup: Uint8Array): number[] {
  const bit = (at: number) => (setup[at >> 3]! >> (at & 7)) & 1;
  const bitsAt = (at: number, size: number) => {
    let value = 0;
    for (let i = 0; i < size; i++) value += bit(at + i) * 2 ** i;
    return value;
  };
  let end = setup.length * 8 - 1;
  // The last bit set ends the header.
  while (end > 0 && !bit(end)) end--;
  let found: number[] = [];
  const flags: number[] = [];
  for (let at = end - 41; at >= 6 && flags.length < 64; at -= 41) {
    // Two numbers that are always zero, and then the number of a mapping.
    if (bitsAt(at + 1, 32) !== 0) break;
    flags.unshift(bit(at));
    if (bitsAt(at - 6, 6) + 1 === flags.length) found = [...flags];
  }
  return found;
}

/** One reader for each stream in the file, chosen by the stream's first packet. */
function oggStream(tally: Tally): { packets: Packets; known: () => boolean } {
  let headers: Uint8Array[] = [];
  let read: Packets | null = null;
  return {
    known: () => read !== null,
    packets: (packet) => {
      if (read) return read(packet);
      headers.push(packet.slice());
      const first = headers[0]!;
      if (text(first, 0, 8) === "OpusHead") {
        if (headers.length === 2) read = opusPackets(tally);
      } else if (text(first, 0, 7) === "\x01vorbis") {
        if (headers.length === 3) read = vorbisPackets(first, packet, tally);
      } else if (text(first, 0, 5) === "\x7fFLAC") {
        // 9 bytes of its own, then "fLaC", four bytes, and the description of the song.
        read = flacPackets(flacRate(first, 17), tally);
      } else headers = [];
    },
  };
}

function countOgg(bytes: Uint8Array, tally: Tally): boolean {
  const streams = new Map<number, ReturnType<typeof oggStream> & { parts: Uint8Array[] }>();
  for (let at = 0; at >= 0 && at + 27 <= bytes.length && tally.next(); ) {
    if (text(bytes, at, at + 4) !== "OggS") {
      at = bytes.indexOf(0x4f, at + 1);
      continue;
    }
    const id = number(bytes, at + 14, 4);
    // The first page of a stream says so. Songs joined end to end can use one number twice.
    if (!streams.has(id) || bytes[at + 5]! & 2) streams.set(id, { ...oggStream(tally), parts: [] });
    const stream = streams.get(id)!;
    if (!(bytes[at + 5]! & 1)) stream.parts = [];
    const lengths = bytes.subarray(at + 27, at + 27 + bytes[at + 26]!);
    let start = at + 27 + lengths.length;
    let end = start;
    for (const length of lengths) {
      end += length;
      if (length === 255) continue;
      const last = bytes.subarray(start, end);
      stream.packets(stream.parts.length ? join([...stream.parts, last]) : last);
      stream.parts = [];
      start = end;
    }
    // The rest of this packet is on a later page.
    if (lengths[lengths.length - 1] === 255) stream.parts.push(bytes.subarray(start, end));
    at = end;
  }
  return [...streams.values()].some((stream) => stream.known());
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const MP4_FOLDERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "moof", "traf"]);

/** Counts the entries in the table of each sound track. How long the entries claim to last is not used. */
function countMp4(bytes: Uint8Array, tally: Tally): boolean {
  type Track = { entries: number; frames: number; rate: number };
  const tracks = new Map<number, Track>();
  let current: Track = { entries: 0, frames: 0, rate: 1 };
  const open = (id: number) => {
    current = tracks.get(id) ?? { entries: 0, frames: 0, rate: 1 };
    tracks.set(id, current);
  };
  const complete = walkBoxes(bytes, (type, at, end) => {
    if (type === "tkhd") open(number(bytes, at + (bytes[at] === 1 ? 20 : 12), 4));
    if (type === "tfhd") open(number(bytes, at + 4, 4));
    if (type === "stsz" || type === "stz2") current.entries += number(bytes, at + 8, 4);
    if (type === "trun") current.entries += number(bytes, at + 4, 4);
    if (type === "stsd") Object.assign(current, mp4Sound(bytes.subarray(at + 8, end)));
    return MP4_FOLDERS.has(type) ? "enter" : "skip";
  });
  // Pictures and unknown kinds of sound have no frames here.
  const sound = [...tracks.values()].filter((track) => track.frames);
  for (const track of sound) tally.add(track.frames, track.rate, track.entries);
  return complete && sound.length > 0;
}

/** How many samples each entry of a track holds, from the track's own description. */
function mp4Sound(entry: Uint8Array): { frames: number; rate: number } | null {
  const inside = (name: string) => {
    let at = 36;
    while (at < entry.length && text(entry, at, at + 4) !== name) at++;
    return entry.subarray(at + 4);
  };
  switch (text(entry, 4, 8)) {
    case "mp4a":
      return aacConfig(inside("esds"), number(entry, 32, 2));
    case "alac":
      return { frames: number(inside("alac"), 4, 4), rate: number(inside("alac"), 24, 4) };
    case "fLaC":
      return { frames: number(inside("dfLa"), 10, 2), rate: flacRate(inside("dfLa"), 8) };
    default:
      return null;
  }
}

/** The AAC decoder goes by its own settings, which need not agree with the track's description. */
function aacConfig(esds: Uint8Array, headerRate: number): { frames: number; rate: number } {
  let at = 4;
  const open = (wanted: number) => {
    const found = esds[at++] === wanted;
    while (esds[at++]! & 0x80);
    return found;
  };
  let isAac = open(3);
  const flags = esds[at + 2]!;
  at += 3;
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + esds[at]!;
  if (flags & 0x20) at += 2;
  isAac = open(4) && isAac;
  // MP3 can be inside MP4 too.
  if (esds[at] === 0x69 || esds[at] === 0x6b) return { frames: 1152, rate: headerRate };
  at += 13;
  isAac = open(5) && isAac;
  // Five bits give the kind, or 31 and six more, and then four give the rate, or 15 and it follows in full.
  const settings = [...esds.subarray(at, at + 5)].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  const from = settings.startsWith("11111") ? 11 : 5;
  const index = parseInt(settings.slice(from, from + 4), 2);
  const rate = index === 15 ? parseInt(settings.slice(from + 4, from + 28), 2) : AAC_RATES[index];
  return { frames: 1024, rate: (isAac && rate) || headerRate };
}

/**
 * Goes through the boxes of an MP4 without calling itself, so no file can nest them too deeply.
 * `visit` can give a number to enter a box from that place. False if there are more boxes than any
 * real song has.
 */
export function walkBoxes(
  bytes: Uint8Array,
  visit: (type: string, start: number, end: number) => "enter" | "skip" | number,
): boolean {
  // A box is entered by going on to what is inside it, and what follows it comes after that anyway.
  const ends = [bytes.length];
  let boxes = 0;
  for (let at = 0; ends.length > 0; ) {
    const end = ends[ends.length - 1]!;
    if (at + 8 > end) {
      at = ends.pop()!;
      continue;
    }
    if (++boxes > 100_000) return false;
    let size = number(bytes, at, 4);
    let header = 8;
    if (size === 1) {
      size = number(bytes, at + 8, 8);
      header = 16;
    }
    if (size === 0) size = end - at;
    if (size < header) {
      at = ends.pop()!;
      continue;
    }
    const boxEnd = Math.min(at + size, end);
    const next = visit(text(bytes, at + 4, at + 8), at + header, boxEnd);
    if (next !== "skip") {
      ends.push(boxEnd);
      at = next === "enter" ? at + header : next;
    } else at = boxEnd;
  }
  return true;
}

function countWebm(bytes: Uint8Array, tally: Tally): boolean {
  type Track = { codec: string; setup: Uint8Array; read: Packets | null };
  const tracks = new Map<number, Track>();
  let track: Track = { codec: "", setup: bytes.subarray(0, 0), read: null };
  let known = true;
  walkWebm(bytes, (id, start, end) => {
    if (!tally.next()) return "stop";
    if (id === WEBM.track) track = { codec: "", setup: bytes.subarray(0, 0), read: null };
    if (id === WEBM.number) tracks.set(number(bytes, start, Math.min(end - start, 8)), track);
    if (id === WEBM.codec) track.codec = text(bytes, start, Math.min(end, start + 32)).replace(/\0+$/, "");
    if (id === WEBM.setup) track.setup = bytes.subarray(start, end);
    if (id === WEBM.simpleBlock || id === WEBM.block) {
      const owner = webmNumber(bytes, start, false);
      const from = tracks.get(owner.value);
      if (from?.codec.startsWith("A_")) {
        from.read ??= webmPackets(from.codec, from.setup, tally);
        // Several packets can share a block. They are nearly always alike.
        const laced = bytes[owner.next + 2]! & 6;
        const packet = bytes.subarray(owner.next + 3 + (laced ? 1 : 0), end);
        if (from.read) from.read(packet, laced ? (bytes[owner.next + 3] ?? 0) + 1 : 1);
        else known = false;
      }
    }
    return WEBM_FOLDERS.has(id) ? "enter" : "skip";
  });
  return known && tally.frames > 0;
}

function webmPackets(codec: string, setup: Uint8Array, tally: Tally): Packets | null {
  if (codec === "A_OPUS") return opusPackets(tally);
  if (codec !== "A_VORBIS") return null;
  // The sizes of the first two headers, each in steps of up to 255, and then all three headers.
  let at = 1;
  const size = () => {
    let total = 0;
    while (setup[at] === 255) total += setup[at++]!;
    return total + (setup[at++] ?? 0);
  };
  const [first, second] = [size(), size()];
  const identity = setup.subarray(at, at + first);
  return vorbisPackets(identity, setup.subarray(at + first + second), tally);
}

export const WEBM = {
  segment: 0x18538067, tracks: 0x1654ae6b, track: 0xae, number: 0xd7, codec: 0x86, setup: 0x63a2, audio: 0xe1,
  channels: 0x9f, cluster: 0x1f43b675, group: 0xa0, block: 0xa1, simpleBlock: 0xa3,
};
const WEBM_FOLDERS = new Set([WEBM.segment, WEBM.tracks, WEBM.track, WEBM.audio, WEBM.cluster, WEBM.group]);

/** WebM numbers start with as many zero bits as they have further bytes. */
function webmNumber(bytes: Uint8Array, at: number, keepMarker: boolean): { value: number; next: number } {
  const length = Math.clz32(bytes[at] ?? 0) - 23;
  let value = keepMarker ? bytes[at]! : bytes[at]! & (0xff >> length);
  let unknown = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + (bytes[at + i] ?? 0);
    unknown &&= bytes[at + i] === 0xff;
  }
  return { value: unknown && !keepMarker ? Infinity : value, next: at + length };
}

/**
 * Goes through a WebM file without calling itself. Going into a part means going on to what is
 * inside it, and what follows comes after that anyway, so where a part ends does not matter.
 */
export function walkWebm(bytes: Uint8Array, visit: (id: number, start: number, end: number) => "enter" | "skip" | "stop"): void {
  for (let at = 0; at < bytes.length; ) {
    const id = webmNumber(bytes, at, true);
    const size = webmNumber(bytes, id.next, false);
    const end = Math.min(size.next + size.value, bytes.length);
    const next = visit(id.value, size.next, end);
    if (next === "stop") return;
    at = next === "enter" ? size.next : end;
  }
}
