import { expect, test } from 'bun:test';
import { AnnexBJoiner } from './h264';

const start = Buffer.from([0, 0, 0, 1]);
const short = Buffer.from([0, 0, 1]);

// Tiny framing fixtures; the FFmpeg test below independently exercises actual
// coded slice data. rbsp fields are escaped before inserting an Annex B prefix.
class RBSP {
  private bits = '';

  fixed(value: number, width: number): this {
    this.bits += value.toString(2).padStart(width, '0');
    return this;
  }

  ue(value: number): this {
    const code = (value + 1).toString(2);
    this.bits += '0'.repeat(code.length - 1) + code;
    return this;
  }

  nal(header: number, prefix: Buffer = start): Buffer {
    const bits = this.bits + '1';
    const bytes = [header];
    let zeros = 0;
    for (let i = 0; i < bits.length; i += 8) {
      const byte = Number.parseInt(bits.slice(i, i + 8).padEnd(8, '0'), 2);
      if (zeros === 2 && byte <= 3) {
        bytes.push(3);
        zeros = 0;
      }
      bytes.push(byte);
      zeros = byte === 0 ? zeros + 1 : 0;
    }
    return Buffer.concat([prefix, Buffer.from(bytes)]);
  }
}

function sps(id = 0, width = 4, frameOnly = true) {
  return new RBSP().fixed(66, 8).fixed(0xc0, 8).fixed(30, 8).ue(id)
    .ue(0).ue(2).ue(1).fixed(0, 1).ue(width - 1).ue(2)
    .fixed(Number(frameOnly), 1).fixed(1, 1).fixed(0, 2).nal(0x67);
}

function pps(id = 0, spsID = 0, prefix: Buffer = start) {
  return new RBSP().ue(id).ue(spsID).fixed(0, 2).ue(0).ue(0).ue(0)
    .fixed(0, 3).ue(0).ue(0).ue(0).fixed(0, 3).nal(0x68, prefix);
}

function slice(frame: number, options: {
  first?: number; idr?: number; pps?: number; prefix?: Buffer; b?: boolean;
} = {}) {
  const idr = options.idr !== undefined;
  const bits = new RBSP().ue(options.first ?? 0).ue(options.b ? 1 : idr ? 2 : 0)
    .ue(options.pps ?? 0).fixed(frame, 4);
  if (idr) bits.ue(options.idr!);
  return bits.fixed(0x7b, 8).nal(idr ? 0x65 : 0x41, options.prefix);
}

function observe(joiner: AnnexBJoiner) {
  const units: Buffer[] = [];
  const times: number[] = [];
  const reasons: string[] = [];
  const stop = joiner.arm({
    unit: (unit, time) => { units.push(unit); times.push(time); },
    end: reason => reasons.push(reason),
  });
  return { units, times, reasons, stop };
}

const aud = Buffer.from([0, 0, 1, 9, 0xf0]);

test('matches cached SPS/PPS IDs and preserves both slices and later AU bytes across any chunk split', () => {
  const joinSps = sps(2);
  const joinPps = pps(4, 2);
  const first = slice(0, { idr: 3, pps: 4, prefix: short });
  const second = slice(0, { idr: 3, pps: 4, first: 5 });
  const next = slice(1, { pps: 4 });
  const tail = slice(2, { pps: 4, prefix: short });
  const input = Buffer.concat([aud, first, second, next, tail]);
  for (let split = 0; split <= input.length; split++) {
    const joiner = new AnnexBJoiner();
    const configs = Buffer.concat([sps(), pps(), joinSps, joinPps]);
    for (const byte of configs) joiner.push(Buffer.from([byte]));
    const { units, reasons } = observe(joiner);
    joiner.push(input.subarray(0, split));
    joiner.push(input.subarray(split));
    expect(units).toEqual([Buffer.concat([aud, joinSps, joinPps, first, second]), next]);
    joiner.end();
    expect(reasons).toEqual(['eof']);
  }
});

test('availability needs a complete matching config, not an IDR', () => {
  const joiner = new AnnexBJoiner();
  joiner.push(Buffer.concat([sps(), pps(0, 1), start]));
  expect(joiner.available).toBe(false);
  joiner.push(pps(4).subarray(start.length));
  expect(joiner.available).toBe(false);
  joiner.push(start);
  expect(joiner.available).toBe(true);
  joiner.end();
  expect(joiner.available).toBe(false);
});

test('armed watermark excludes a pre-click IDR, split prefix, and pre-click AUD', () => {
  const idr = slice(0, { idr: 0 });
  const newIDR = slice(0, { idr: 1 });
  const existing = Buffer.concat([aud, idr, slice(1)]);
  for (const index of [1, aud.length, aud.length + 1, aud.length + 3,
    aud.length + 4, aud.length + idr.length, existing.length]) {
    const joiner = new AnnexBJoiner();
    joiner.push(Buffer.concat([sps(), pps(), existing.subarray(0, index)]));
    const { units } = observe(joiner);
    joiner.push(Buffer.concat([existing.subarray(index), newIDR, slice(1)]));
    expect(units).toEqual([Buffer.concat([sps(), pps(), newIDR])]);
  }
  // No AUD: the 3/4-byte start code itself must still be entirely post-click.
  for (let index = 1; index < idr.length; index++) {
    const joiner = new AnnexBJoiner();
    joiner.push(Buffer.concat([sps(), pps(), idr.subarray(0, index)]));
    const { units } = observe(joiner);
    joiner.push(Buffer.concat([idr.subarray(index), slice(1), newIDR, slice(1)]));
    expect(units).toEqual([Buffer.concat([sps(), pps(), newIDR])]);
  }
});

test('drops a partly delivered multi-slice last picture without dropping the previous complete picture', () => {
  const joiner = new AnnexBJoiner();
  const { units, reasons } = observe(joiner);
  const idr = slice(0, { idr: 1 });
  const p = slice(1);
  const p2 = slice(1, { first: 4 });
  const laterSecond = slice(2, { first: 4 });
  joiner.push(Buffer.concat([sps(), pps(), idr, p, p2, slice(2), laterSecond.subarray(0, 6)]));
  expect(units).toEqual([Buffer.concat([sps(), pps(), idr]), Buffer.concat([p, p2])]);
  joiner.end();
  joiner.end();
  joiner.push(slice(3));
  expect(units).toHaveLength(2);
  expect(reasons).toEqual(['eof']);
});

test('timestamps the first VCL start, not a later slice, AUD, or the next-picture proof', () => {
  const joiner = new AnnexBJoiner();
  const { units, times, reasons } = observe(joiner);
  const first = slice(0, { idr: 0 });
  const firstSecond = slice(0, { idr: 0, first: 4 });
  const second = slice(1, { prefix: short });
  const third = slice(2);
  const thirdSecond = slice(2, { first: 4 });
  const fourth = slice(3);
  const tail = slice(4);

  // Split both the start code and the slice header across received chunks.
  joiner.push(Buffer.concat([sps(), pps(), first.subarray(0, 2)]), 0);
  joiner.push(first.subarray(2, start.length + 1), 5);
  joiner.push(Buffer.concat([first.subarray(start.length + 1), firstSecond]), 12);
  joiner.push(second.subarray(0, 1), 73);
  expect(times).toEqual([]);
  joiner.push(second.subarray(1), 77);
  expect(times).toEqual([0]);
  joiner.push(Buffer.concat([third, thirdSecond]), 1077);
  expect(times).toEqual([0, 73]);

  // AUD proves picture 3 is done, but isn't the start time of picture 4.
  joiner.push(aud, 1100);
  expect(times).toEqual([0, 73, 1077]);
  joiner.push(fourth.subarray(0, start.length), 1151);
  joiner.push(Buffer.concat([fourth.subarray(start.length), tail]), 1160);
  joiner.end();

  expect(times).toEqual([0, 73, 1077, 1151]);
  expect(units).toEqual([Buffer.concat([sps(), pps(), first, firstSecond]),
    second, Buffer.concat([third, thirdSecond]), Buffer.concat([aud, fourth])]);
  expect(reasons).toEqual(['eof']);
});

test('duplicate config with different prefixes survives; format change stops before copying changed bytes', () => {
  const joiner = new AnnexBJoiner();
  const { units, reasons } = observe(joiner);
  const idr = slice(0, { idr: 2 });
  const same = pps(0, 0, short);
  const next = slice(1);
  joiner.push(Buffer.concat([sps(), pps(), idr, same, next, sps(0, 5), slice(2)]));
  expect(units).toEqual([Buffer.concat([sps(), pps(), idr]), Buffer.concat([same, next])]);
  expect(reasons).toEqual(['configuration-changed']);
  expect(joiner.available).toBe(false);
});

test('unsubscribing isolates arms; emitted buffers do not alias cached parameters or input', () => {
  const joiner = new AnnexBJoiner();
  const first = observe(joiner);
  expect(() => observe(joiner)).toThrow('already armed');
  const bytes = Buffer.concat([sps(), pps(), slice(0, { idr: 0 }), slice(1)]);
  joiner.push(bytes);
  first.units[0]!.fill(0);
  bytes.fill(0);
  first.stop();
  const second = observe(joiner);
  first.stop();
  const idr = slice(0, { idr: 1 });
  const p = slice(1);
  joiner.push(Buffer.concat([idr, p]));
  joiner.end();
  expect(first.units).toHaveLength(1);
  expect(first.reasons).toEqual([]);
  expect(second.units).toEqual([Buffer.concat([sps(), pps(), idr])]);
  expect(second.reasons).toEqual(['eof']);
});

test('rejects unmatched PPS/SPS, unsupported frame layout or slice type, and keeps failure terminal', () => {
  const cases = [
    [sps(), pps(0, 1), slice(0, { idr: 0 })],
    [sps(), pps(), slice(0, { idr: 0, pps: 1 })],
    [sps(0, 4, false), pps(), slice(0, { idr: 0 })],
    [sps(), pps(), slice(0, { idr: 0 }), slice(1, { b: true })],
    [sps(), pps(), slice(0, { idr: 0 }), slice(0, { idr: 0 })],
    [Buffer.from([0xde, 0xad, 0xbe, 0xef])],
  ];
  for (const parts of cases) {
    const joiner = new AnnexBJoiner();
    const { units, reasons } = observe(joiner);
    joiner.push(Buffer.concat(parts));
    joiner.end();
    expect(joiner.available).toBe(false);
    expect(units).toEqual([]);
    expect(reasons).toEqual(['unsupported']);
    expect(observe(joiner).reasons).toEqual(['unsupported']);
  }
});

test('bounds unterminated NAL, leading non-VCL accumulation and zero runs', () => {
  for (const data of [
    Buffer.concat([start, Buffer.from([6]), Buffer.alloc(8 * 1024 * 1024, 0xff)]),
    Buffer.concat(Array.from({ length: 1026 }, () => Buffer.from([0, 0, 1, 6, 0x80]))),
    Buffer.alloc(4097),
  ]) {
    const joiner = new AnnexBJoiner();
    const { units, reasons } = observe(joiner);
    joiner.push(data);
    expect(units).toEqual([]);
    expect(reasons).toEqual(['unsupported']);
  }
});

const ffmpeg = Bun.which('ffmpeg');

function ff(args: string[], stdin: Buffer | undefined = undefined): Buffer {
  const result = Bun.spawnSync([ffmpeg!, '-hide_banner', '-v', 'error', ...args], {
    stdin: stdin ?? 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
  return result.stdout;
}

function hashes(data: Buffer): string[] {
  return ff(['-xerror', '-f', 'h264', '-i', 'pipe:0', '-f', 'framehash', 'pipe:1'], data)
    .toString().split('\n').filter(line => /^\d+,/.test(line))
    .map(line => line.split(',').at(-1)!.trim());
}

test.skipIf(!ffmpeg)('FFmpeg decodes an exact no-pre-roll prefix of real high-profile multi-slice pictures', () => {
  const input = ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10',
    '-frames:v', '8', '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-x264-params', 'threads=1:slices=2:bframes=0:keyint=3:min-keyint=3:scenecut=0:repeat-headers=1:aud=0',
    '-f', 'h264', 'pipe:1']);
  const pictures: { offset: number; nextSlice?: number; header?: number }[] = [];
  for (let i = 2; i + 2 < input.length; i++) {
    if (input[i] !== 1 || input[i - 1] !== 0 || input[i - 2] !== 0) continue;
    const type = input[i + 1]! & 31;
    if (type !== 1 && type !== 5) continue;
    const offset = i - (input[i - 3] === 0 ? 3 : 2);
    // first_mb_in_slice == 0 is a one-bit Exp-Golomb code.
    if (input[i + 2]! & 128) pictures.push({ offset });
    else Object.assign(pictures.at(-1)!, { nextSlice: offset, header: i + 1 });
  }
  expect(pictures).toHaveLength(8);
  expect(pictures.every(picture => picture.nextSlice !== undefined)).toBe(true);

  const joiner = new AnnexBJoiner();
  const click = pictures[1]!.nextSlice! + 1;
  joiner.push(input.subarray(0, click));
  expect(joiner.available).toBe(true);
  const { units, reasons } = observe(joiner);
  const cut = pictures[7]!.header! + 3;
  for (let offset = click; offset < cut; offset += 17) {
    joiner.push(input.subarray(offset, Math.min(cut, offset + 17)));
  }
  joiner.end();
  expect(reasons).toEqual(['eof']);
  expect(units).toHaveLength(4);
  const expected = hashes(input);
  expect(expected).toHaveLength(8);
  expect(hashes(Buffer.concat(units))).toEqual(expected.slice(3, 7));
});
