type EndReason = 'eof' | 'unsupported' | 'configuration-changed';
type Callbacks = { unit(data: Buffer, receivedAtMs: number): void; end(reason: EndReason): void };

const MAX_NAL = 8 * 1024 * 1024;
const MAX_UNIT = 16 * 1024 * 1024;
const MAX_UNIT_NALS = 1024;
const MAX_CONFIG = 4096;
const MAX_CONFIG_COUNT = 32;
const MAX_CONFIG_TOTAL = 64 * 1024;
const MAX_SLICE_HEADER = 128;
const START_CODE = Buffer.from([0, 0, 0, 1]);

class Unsupported extends Error {}
class Incomplete extends Error {}

function requireSupported(condition: unknown): asserts condition {
  if (!condition) throw new Unsupported();
}

// Only read fields used for framing and parameter-set validation, never entropy
// decode a picture. Remove emulation-prevention bytes as the fields are read.
class Bits {
  private offset = 0;
  private zeros = 0;
  private byte = 0;
  private left = 0;

  constructor(private readonly bytes: Buffer) {}

  read(n: number): number {
    let value = 0;
    while (n-- > 0) {
      if (!this.left) {
        if (this.offset === this.bytes.length) throw new Incomplete();
        let byte = this.bytes[this.offset++]!;
        if (this.zeros === 2) {
          requireSupported(byte >= 3);
          if (byte === 3) {
            if (this.offset === this.bytes.length) throw new Incomplete();
            byte = this.bytes[this.offset++]!;
            requireSupported(byte <= 3);
            this.zeros = 0;
          }
        }
        this.zeros = byte === 0 ? this.zeros + 1 : 0;
        this.byte = byte;
        this.left = 8;
      }
      value = value * 2 + ((this.byte >> --this.left) & 1);
    }
    return value;
  }

  ue(max = 0x7ffffffe): number {
    let zeros = 0;
    while (!this.read(1)) requireSupported(++zeros <= 30);
    const value = 2 ** zeros - 1 + this.read(zeros);
    requireSupported(value <= max);
    return value;
  }

  se(max?: number): number {
    const code = this.ue(max === undefined ? undefined : max * 2);
    return code % 2 ? (code + 1) / 2 : -code / 2;
  }

  more(): boolean {
    // Optional PPS extension is present if the rest isn't rbsp_trailing_bits.
    if (this.left === 0) {
      return this.offset + 1 !== this.bytes.length || this.bytes[this.offset] !== 128;
    }
    return this.offset < this.bytes.length ||
      (this.byte & ((1 << this.left) - 1)) !== 1 << (this.left - 1);
  }

  trailing(): void {
    requireSupported(this.read(1) === 1 && this.read(this.left) === 0 &&
      this.offset === this.bytes.length);
  }
}

function skipHrd(bits: Bits): void {
  const count = bits.ue(31) + 1;
  bits.read(8);
  for (let i = 0; i < count; i++) {
    bits.ue();
    bits.ue();
    bits.read(1);
  }
  bits.read(20);
}

function readVui(bits: Bits): void {
  if (bits.read(1) && bits.read(8) === 255) bits.read(32);
  if (bits.read(1)) bits.read(1);
  if (bits.read(1)) {
    bits.read(4);
    if (bits.read(1)) bits.read(24);
  }
  if (bits.read(1)) {
    bits.ue(5);
    bits.ue(5);
  }
  if (bits.read(1)) {
    bits.read(32);
    bits.read(32);
    bits.read(1);
  }
  const nalHrd = bits.read(1);
  if (nalHrd) skipHrd(bits);
  const vclHrd = bits.read(1);
  if (vclHrd) skipHrd(bits);
  if (nalHrd || vclHrd) bits.read(1);
  bits.read(1); // pic_struct_present_flag
  if (bits.read(1)) {
    bits.read(1);
    bits.ue(16);
    bits.ue(16);
    bits.ue(16);
    bits.ue(16);
    requireSupported(bits.ue(0) === 0); // max_num_reorder_frames
    bits.ue(16);
  }
}

type Sps = {
  id: number; bytes: Buffer; frameBits: number; pocBits: number; pictureMbs: number;
};
type Pps = { id: number; bytes: Buffer; spsID: number; bottomPoc: boolean };
type Config = Sps | Pps;

function readSps(bytes: Buffer): Sps {
  const bits = new Bits(bytes.subarray(1));
  const profile = bits.read(8);
  requireSupported((bits.read(8) & 3) === 0);
  bits.read(8); // level
  const id = bits.ue(31);
  if (profile === 100) {
    requireSupported(bits.ue(1) === 1); // 8-bit 4:2:0 High Profile
    requireSupported(bits.ue(0) === 0 && bits.ue(0) === 0);
    requireSupported(bits.read(2) === 0); // no lossless bypass or custom scaling lists
  } else {
    requireSupported(profile === 66 || profile === 77);
  }
  const frameBits = bits.ue(12) + 4;
  const pocType = bits.ue(2);
  requireSupported(pocType !== 1);
  const pocBits = pocType === 0 ? bits.ue(12) + 4 : 0;
  bits.ue(16); // max_num_ref_frames
  requireSupported(bits.read(1) === 0); // no gaps in frame_num
  const width = bits.ue(511) + 1;
  const height = bits.ue(511) + 1;
  const pictureMbs = width * height;
  requireSupported(pictureMbs <= 65536);
  requireSupported(bits.read(1) === 1); // frame_mbs_only_flag
  bits.read(1); // direct_8x8_inference_flag
  if (bits.read(1)) {
    const left = bits.ue(width * 8);
    const right = bits.ue(width * 8);
    const top = bits.ue(height * 8);
    const bottom = bits.ue(height * 8);
    requireSupported(left + right < width * 8 && top + bottom < height * 8);
  }
  if (bits.read(1)) readVui(bits);
  bits.trailing();
  return { id, bytes, frameBits, pocBits, pictureMbs };
}

function readPps(bytes: Buffer): Pps {
  const bits = new Bits(bytes.subarray(1));
  const id = bits.ue(255);
  const spsID = bits.ue(31);
  bits.read(1); // entropy_coding_mode_flag
  const bottomPoc = !!bits.read(1);
  requireSupported(bits.ue(0) === 0); // no slice groups
  bits.ue(31);
  bits.ue(31);
  bits.read(1);
  requireSupported(bits.read(2) <= 2);
  bits.se(26);
  bits.se(26);
  bits.se(12);
  bits.read(2); // deblocking_filter_control_present_flag, constrained_intra_pred_flag
  requireSupported(bits.read(1) === 0); // no redundant pictures
  if (bits.more()) {
    bits.read(1); // transform_8x8_mode_flag
    requireSupported(bits.read(1) === 0); // no custom scaling lists
    bits.se(12);
  }
  bits.trailing();
  return { id, bytes, spsID, bottomPoc };
}

type Slice = {
  sps: Sps; pps: Pps; firstMb: number; type: number; frame: number;
  ref: boolean; idr: boolean; idrID: number; poc: number; deltaPoc: number;
  receivedAtMs: number;
};

function samePicture(a: Slice, b: Slice): boolean {
  return a.pps === b.pps && a.sps === b.sps && a.frame === b.frame &&
    a.ref === b.ref && a.idr === b.idr && a.idrID === b.idrID &&
    a.poc === b.poc && a.deltaPoc === b.deltaPoc;
}

type Nal = { start: number; type: number; bytes: Buffer };
type AccessUnit = { nals: Nal[]; size: number; first?: Slice; lastMb: number };
type Arm = { callbacks: Callbacks; watermark: number; joined?: Slice };

// A recognizer for screenrecord's progressive, no-B-slice Annex B subset,
// not a general H.264 parser. A boundary is established by a supported next
// slice header (picture identity), or by a leading non-VCL NAL for the next AU.
export class AnnexBJoiner {
  private position = 0;
  private zeros = 0;
  private readonly zeroTimes = [0, 0, 0];
  private scan = Buffer.alloc(0);
  private scanSize = 0;
  private scanStart = -1;
  private scanReceivedAtMs = 0;
  private header = 0;
  private type = 0;
  private slice?: Slice;
  private au: AccessUnit = { nals: [], size: 0, lastMb: -1 };
  private sps = new Map<number, Sps>();
  private pps = new Map<number, Pps>();
  private configSize = 0;
  private subscriber?: Arm;
  private terminal?: EndReason;

  get available(): boolean {
    if (this.terminal) return false;
    for (const pps of this.pps.values()) {
      if (this.sps.has(pps.spsID)) return true;
    }
    return false;
  }

  arm(callbacks: Callbacks): () => void {
    if (this.terminal) {
      callbacks.end(this.terminal);
      return () => {};
    }
    if (this.subscriber) throw new Error('Annex B stream already armed');
    const arm: Arm = { callbacks, watermark: this.position };
    this.subscriber = arm;
    return () => { if (this.subscriber === arm) this.subscriber = undefined; };
  }

  push(data: Buffer, receivedAtMs = performance.now()): void {
    if (this.terminal || !data.length) return;
    const base = this.position;
    this.position += data.length;
    let from = 0;
    let inheritedZeros = this.zeros;
    try {
      for (let i = 0; i < data.length; i++) {
        const byte = data[i]!;
        if (byte === 0) {
          this.zeroTimes[this.zeros % 3] = receivedAtMs;
          requireSupported(++this.zeros <= MAX_CONFIG);
          continue;
        }
        if (byte === 1 && this.zeros >= 2) {
          const stop = i - this.zeros;
          if (stop > from) this.append(data.subarray(from, stop));
          this.finishNal();
          if (this.terminal) return;
          this.scanStart = base + stop;
          // Remember the chunk containing the beginning of the start code,
          // ignoring any earlier padding zeros in the run. The 0x01 byte,
          // slice header, and proof of a full picture can all arrive later.
          this.scanReceivedAtMs = this.zeroTimes[Math.max(0, this.zeros - 3) % 3]!;
          this.header = this.zeros + 1;
          this.appendZeros(this.zeros);
          this.append(data.subarray(i, i + 1));
          from = i + 1;
        } else if (inheritedZeros) {
          this.appendZeros(inheritedZeros);
        }
        this.zeros = 0;
        inheritedZeros = 0;
      }
      const stop = data.length - this.zeros;
      if (stop > from) this.append(data.subarray(from, stop));
      this.probe(false);
    } catch (error) {
      if (!(error instanceof Unsupported || error instanceof Incomplete)) throw error;
      this.finish('unsupported');
    }
  }

  end(): void {
    // Never turn EOF (or Stop) into a delimiter for a possibly truncated NAL/AU.
    this.finish('eof');
  }

  private reserve(extra: number): void {
    requireSupported(this.scanStart >= 0 && this.scanSize + extra <= MAX_NAL);
    if (this.scanSize + extra > this.scan.length) {
      const next = Buffer.allocUnsafe(Math.min(MAX_NAL,
        Math.max(this.scanSize + extra, this.scan.length * 2, 256)));
      this.scan.copy(next, 0, 0, this.scanSize);
      this.scan = next;
    }
  }

  private append(data: Buffer): void {
    this.reserve(data.length);
    data.copy(this.scan, this.scanSize);
    this.scanSize += data.length;
  }

  private appendZeros(count: number): void {
    this.reserve(count);
    this.scan.fill(0, this.scanSize, this.scanSize + count);
    this.scanSize += count;
  }

  private readSlice(nal: number): Slice {
    const bits = new Bits(this.scan.subarray(this.header + 1,
      Math.min(this.scanSize, this.header + 1 + MAX_SLICE_HEADER)));
    const firstMb = bits.ue(65535);
    const type = bits.ue(9) % 5;
    requireSupported(type === 0 || type === 2); // P or I
    const pps = this.pps.get(bits.ue(255));
    const sps = pps && this.sps.get(pps.spsID);
    requireSupported(pps && sps && firstMb < sps.pictureMbs);
    const frame = bits.read(sps.frameBits);
    const idr = (nal & 31) === 5;
    const ref = (nal & 96) !== 0;
    requireSupported(!idr || (ref && type === 2 && frame === 0));
    const idrID = idr ? bits.ue(65535) : 0;
    const poc = bits.read(sps.pocBits);
    const deltaPoc = sps.pocBits && pps.bottomPoc ? bits.se() : 0;
    return {
      sps, pps, firstMb, type, frame, ref, idr, idrID, poc, deltaPoc,
      receivedAtMs: this.scanReceivedAtMs,
    };
  }

  private probe(complete: boolean): void {
    if (this.type || this.scanStart < 0) return;
    if (this.scanSize <= this.header) {
      requireSupported(!complete);
      return;
    }
    const nal = this.scan[this.header]!;
    const type = nal & 31;
    requireSupported(!(nal & 128));
    switch (type) {
      case 1: case 5: {
        let slice: Slice;
        try {
          slice = this.readSlice(nal);
        } catch (error) {
          if (error instanceof Incomplete && !complete &&
              this.scanSize - this.header - 1 < MAX_SLICE_HEADER) return;
          throw error;
        }
        if (!this.au.first || !samePicture(this.au.first, slice)) {
          requireSupported(slice.firstMb === 0);
          if (this.au.first) this.emit();
        } else {
          requireSupported(slice.firstMb > this.au.lastMb && slice.type === this.au.first.type);
        }
        if (this.terminal) return;
        const joined = this.subscriber?.joined;
        if (joined && (joined.sps !== slice.sps || joined.pps !== slice.pps)) {
          this.finish('configuration-changed');
          return;
        }
        this.slice = slice;
        break;
      }
      case 6: case 7: case 8: case 9:
        requireSupported(!!(nal & 96) === (type === 7 || type === 8));
        if (this.au.first) this.emit();
        break;
      case 12:
        requireSupported(!(nal & 96)); // filler does not itself delimit an AU
        break;
      default:
        throw new Unsupported();
    }
    this.type = type;
  }

  private cache<T extends Config>(map: Map<number, T>, config: T, joined?: T): void {
    if (joined && !joined.bytes.equals(config.bytes)) {
      this.finish('configuration-changed');
      return;
    }
    const previous = map.get(config.id);
    if (previous?.bytes.equals(config.bytes)) return;
    const size = this.configSize + config.bytes.length - (previous?.bytes.length ?? 0);
    requireSupported((previous || this.sps.size + this.pps.size < MAX_CONFIG_COUNT) &&
      size <= MAX_CONFIG_TOTAL);
    this.configSize = size;
    map.set(config.id, config);
  }

  private finishNal(): void {
    if (this.scanStart < 0) return;
    this.probe(true);
    if (this.terminal) return;
    requireSupported(this.scanSize > this.header + 1 &&
      this.au.nals.length < MAX_UNIT_NALS && this.au.size + this.scanSize <= MAX_UNIT);
    const bytes = Buffer.from(this.scan.subarray(0, this.scanSize));
    const payload = bytes.subarray(this.header);
    const type = this.type;
    if (type === 7 || type === 8) {
      requireSupported(payload.length <= MAX_CONFIG);
      const joined = this.subscriber?.joined;
      // The payload alone is the configuration; equivalent 3/4-byte Annex B
      // prefixes and extra zero_byte padding are not a format change.
      if (type === 7) this.cache(this.sps, readSps(Buffer.from(payload)), joined?.sps);
      else this.cache(this.pps, readPps(Buffer.from(payload)), joined?.pps);
      if (this.terminal) return;
    } else if (type === 9) {
      requireSupported(payload.length === 2 && (payload[1]! & 31) === 16 &&
        this.au.nals.every(nal => nal.type === 7 || nal.type === 8));
    }
    if (this.slice) {
      this.au.first ??= this.slice;
      this.au.lastMb = this.slice.firstMb;
    }
    this.au.nals.push({ bytes, type, start: this.scanStart });
    this.au.size += bytes.length;
    this.scanSize = this.type = 0;
    this.slice = undefined;
  }

  private emit(): void {
    const previous = this.au;
    this.au = { nals: [], size: 0, lastMb: -1 };
    const arm = this.subscriber;
    const picture = previous.first;
    if (!arm || !picture) return;
    if (arm.joined) {
      arm.callbacks.unit(Buffer.concat(previous.nals.map(nal => nal.bytes), previous.size),
        picture.receivedAtMs);
      return;
    }
    const original = previous.nals.filter(nal => nal.type !== 7 && nal.type !== 8);
    if (!picture.idr || original.some(nal => nal.start < arm.watermark)) return;
    // Keep AUD first, if present, and replace any existing parameter sets with
    // exactly the sets referenced by this IDR. Copies never alias cached data.
    const aud = original[0]?.type === 9 ? original.shift() : undefined;
    const config = [START_CODE, picture.sps.bytes, START_CODE, picture.pps.bytes];
    arm.joined = picture;
    arm.callbacks.unit(Buffer.concat([...(aud ? [aud.bytes] : []),
      ...config, ...original.map(nal => nal.bytes)]), picture.receivedAtMs);
  }

  private finish(reason: EndReason): void {
    if (this.terminal) return;
    this.terminal = reason;
    const arm = this.subscriber;
    this.subscriber = undefined;
    this.scan = Buffer.alloc(0);
    this.au = { nals: [], size: 0, lastMb: -1 };
    this.sps.clear();
    this.pps.clear();
    this.slice = undefined;
    arm?.callbacks.end(reason);
  }
}
