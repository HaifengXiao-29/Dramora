import "server-only";

/**
 * A minimal MP4 (ISO/IEC 14496-12 / -14 / -15) muxer for the local video
 * simulator (simulated-video.ts): one H.264 video track ('avc1' + 'avcC')
 * and, optionally, one AAC audio track ('mp4a' + 'esds'). Progressive (not
 * fragmented), "fast start" (moov before mdat), one chunk per track, no edit
 * lists: ftyp · moov(mvhd, trak…) · mdat(video samples, audio samples).
 *
 * Pure byte building, no I/O. lib/media/validate.ts validates the result
 * like any provider's file.
 */

const encoder = new TextEncoder();

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u8(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff);
}

function u16(value: number): Uint8Array {
  return Uint8Array.of((value >>> 8) & 0xff, value & 0xff);
}

function u24(value: number): Uint8Array {
  return Uint8Array.of((value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function u32(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) throw new RangeError("mp4: u32 out of range");
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function fourcc(type: string): Uint8Array {
  if (!/^[\x20-\x7e]{4}$/.test(type)) throw new RangeError("mp4: invalid box type");
  return encoder.encode(type);
}

/** A box: 32-bit size, type, payload. */
export function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(payload);
  return concat([u32(8 + body.length), fourcc(type), body]);
}

/** A full box: version and flags in front of the payload. */
export function fullBox(type: string, version: number, flags: number, ...payload: Uint8Array[]): Uint8Array {
  return box(type, u8(version), u24(flags), ...payload);
}

/** The unity matrix of mvhd / tkhd. */
const MATRIX = concat([u32(0x0001_0000), u32(0), u32(0), u32(0), u32(0x0001_0000), u32(0), u32(0), u32(0), u32(0x4000_0000)]);

/** ISO 639-2 "und" packed into 15 bits (mdhd language). */
const LANGUAGE_UND = 0x55c4;

/** An MPEG-4 descriptor (tag, one-byte length: every descriptor here is < 128 bytes). */
function descriptor(tag: number, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(payload);
  if (body.length > 127) throw new RangeError("mp4: descriptor too long");
  return concat([u8(tag), u8(body.length), body]);
}

export type Mp4VideoTrack = {
  width: number;
  height: number;
  /** Media timescale (ticks per second) and the duration of every sample in ticks (constant frame rate). */
  timescale: number;
  sampleDuration: number;
  /** Profile, compatibility flags and level as in the SPS (avcC). */
  profile: number;
  compatibility: number;
  level: number;
  /** Parameter-set NAL units (header byte included, no length prefix). */
  sps: Uint8Array;
  pps: Uint8Array;
  /** One sample per frame: length-prefixed NAL units (4-byte lengths). Sample 1 is the only sync sample. */
  samples: readonly Uint8Array[];
};

export type Mp4AudioTrack = {
  sampleRate: number;
  channels: number;
  /** The AudioSpecificConfig (esds DecoderSpecificInfo). */
  audioSpecificConfig: Uint8Array;
  /** Audio samples per frame (AAC: 1024); every sample has this duration in the track's timescale (= sampleRate). */
  samplesPerFrame: number;
  frames: readonly Uint8Array[];
  /** Average bitrate written into esds (bits per second). */
  bitrate: number;
};

export type Mp4Movie = {
  /** The movie header's timescale and duration (mvhd), and the tracks' duration in it (tkhd). */
  movieTimescale: number;
  video: Mp4VideoTrack;
  audio?: Mp4AudioTrack;
};

function stts(count: number, delta: number): Uint8Array {
  return fullBox("stts", 0, 0, u32(1), u32(count), u32(delta));
}

function stsc(samplesPerChunk: number): Uint8Array {
  return fullBox("stsc", 0, 0, u32(1), u32(1), u32(samplesPerChunk), u32(1));
}

function stsz(sizes: readonly number[]): Uint8Array {
  const uniform = sizes.every((size) => size === sizes[0]);
  if (uniform) return fullBox("stsz", 0, 0, u32(sizes[0]), u32(sizes.length));
  return fullBox("stsz", 0, 0, u32(0), u32(sizes.length), ...sizes.map(u32));
}

function stco(offset: number): Uint8Array {
  return fullBox("stco", 0, 0, u32(1), u32(offset));
}

function dinf(): Uint8Array {
  // One data reference: "this file" (url flag 1, no location).
  return box("dinf", fullBox("dref", 0, 0, u32(1), fullBox("url ", 0, 1)));
}

function tkhd(options: { trackId: number; duration: number; volume: number; width: number; height: number }): Uint8Array {
  return fullBox(
    "tkhd",
    0,
    0x000003, // enabled, in the movie
    u32(0), // creation_time
    u32(0), // modification_time
    u32(options.trackId),
    u32(0), // reserved
    u32(options.duration),
    u32(0),
    u32(0), // reserved
    u16(0), // layer
    u16(0), // alternate_group
    u16(options.volume),
    u16(0), // reserved
    MATRIX,
    u32(options.width * 0x1_0000),
    u32(options.height * 0x1_0000),
  );
}

function mdhd(timescale: number, duration: number): Uint8Array {
  return fullBox("mdhd", 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(LANGUAGE_UND), u16(0));
}

function hdlr(handler: "vide" | "soun", name: string): Uint8Array {
  return fullBox("hdlr", 0, 0, u32(0), fourcc(handler), u32(0), u32(0), u32(0), encoder.encode(`${name}\0`));
}

function avc1(track: Mp4VideoTrack): Uint8Array {
  const avcC = box(
    "avcC",
    u8(1), // configurationVersion
    u8(track.profile),
    u8(track.compatibility),
    u8(track.level),
    u8(0xfc | 3), // lengthSizeMinusOne = 3
    u8(0xe0 | 1), // one SPS
    u16(track.sps.length),
    track.sps,
    u8(1), // one PPS
    u16(track.pps.length),
    track.pps,
  );
  const compressor = new Uint8Array(32); // a Pascal string; left empty
  return box(
    "avc1",
    new Uint8Array(6), // reserved
    u16(1), // data_reference_index
    u16(0), // pre_defined
    u16(0), // reserved
    new Uint8Array(12), // pre_defined
    u16(track.width),
    u16(track.height),
    u32(0x0048_0000), // 72 dpi
    u32(0x0048_0000),
    u32(0), // reserved
    u16(1), // frame_count
    compressor,
    u16(0x0018), // depth
    u16(0xffff), // pre_defined = -1
    avcC,
  );
}

function mp4a(track: Mp4AudioTrack): Uint8Array {
  const esds = fullBox(
    "esds",
    0,
    0,
    descriptor(
      0x03, // ES_Descriptor
      u16(0), // ES_ID
      u8(0), // no stream dependence, URL or OCR; priority 0
      descriptor(
        0x04, // DecoderConfigDescriptor
        u8(0x40), // objectTypeIndication: Audio ISO/IEC 14496-3
        u8((0x05 << 2) | 1), // streamType audio, upStream 0, reserved 1
        u24(0), // bufferSizeDB
        u32(track.bitrate), // maxBitrate
        u32(track.bitrate), // avgBitrate
        descriptor(0x05, track.audioSpecificConfig), // DecoderSpecificInfo
      ),
      descriptor(0x06, u8(0x02)), // SLConfigDescriptor: predefined (MP4)
    ),
  );
  return box(
    "mp4a",
    new Uint8Array(6), // reserved
    u16(1), // data_reference_index
    u32(0),
    u32(0), // reserved
    u16(track.channels),
    u16(16), // samplesize
    u16(0), // pre_defined
    u16(0), // reserved
    u32(track.sampleRate * 0x1_0000), // samplerate (16.16)
    esds,
  );
}

function checkMovie(movie: Mp4Movie): void {
  const { video, audio } = movie;
  const positive = (value: number) => Number.isInteger(value) && value > 0 && value <= 0xffff_ffff;
  if (!positive(movie.movieTimescale) || !positive(video.timescale) || !positive(video.sampleDuration)) throw new RangeError("mp4: invalid timing");
  if (!positive(video.width) || !positive(video.height) || video.width > 0xffff || video.height > 0xffff) throw new RangeError("mp4: invalid size");
  if (video.samples.length === 0) throw new RangeError("mp4: no video samples");
  if (audio) {
    if (!positive(audio.sampleRate) || !positive(audio.channels) || !positive(audio.samplesPerFrame) || audio.frames.length === 0) {
      throw new RangeError("mp4: invalid audio track");
    }
  }
}

/** The whole file. The movie's duration is its longest track's. */
export function muxMp4(movie: Mp4Movie): Uint8Array {
  checkMovie(movie);
  const { video, audio } = movie;
  const videoTicks = video.samples.length * video.sampleDuration;
  const audioTicks = audio ? audio.frames.length * audio.samplesPerFrame : 0;
  const inMovie = (ticks: number, timescale: number) => Math.round((ticks * movie.movieTimescale) / timescale);
  const videoDuration = inMovie(videoTicks, video.timescale);
  const audioDuration = audio ? inMovie(audioTicks, audio.sampleRate) : 0;
  const movieDuration = Math.max(videoDuration, audioDuration);

  const ftyp = box("ftyp", fourcc("isom"), u32(0x200), fourcc("isom"), fourcc("iso2"), fourcc("avc1"), fourcc("mp41"));
  const videoData = concat(video.samples);
  const audioData = audio ? concat(audio.frames) : new Uint8Array(0);

  // stco holds absolute offsets, and moov's size doesn't depend on their values: build it, measure, build again.
  const buildMoov = (videoOffset: number, audioOffset: number): Uint8Array => {
    const mvhd = fullBox(
      "mvhd",
      0,
      0,
      u32(0), // creation_time
      u32(0), // modification_time
      u32(movie.movieTimescale),
      u32(movieDuration),
      u32(0x0001_0000), // rate 1.0
      u16(0x0100), // volume 1.0
      new Uint8Array(10), // reserved
      MATRIX,
      new Uint8Array(24), // pre_defined
      u32(audio ? 3 : 2), // next_track_ID
    );
    const videoTrak = box(
      "trak",
      tkhd({ trackId: 1, duration: videoDuration, volume: 0, width: video.width, height: video.height }),
      box(
        "mdia",
        mdhd(video.timescale, videoTicks),
        hdlr("vide", "VideoHandler"),
        box(
          "minf",
          fullBox("vmhd", 0, 1, u16(0), u16(0), u16(0), u16(0)),
          dinf(),
          box(
            "stbl",
            fullBox("stsd", 0, 0, u32(1), avc1(video)),
            stts(video.samples.length, video.sampleDuration),
            fullBox("stss", 0, 0, u32(1), u32(1)),
            stsc(video.samples.length),
            stsz(video.samples.map((sample) => sample.length)),
            stco(videoOffset),
          ),
        ),
      ),
    );
    const audioTrak = audio
      ? box(
          "trak",
          tkhd({ trackId: 2, duration: audioDuration, volume: 0x0100, width: 0, height: 0 }),
          box(
            "mdia",
            mdhd(audio.sampleRate, audioTicks),
            hdlr("soun", "SoundHandler"),
            box(
              "minf",
              fullBox("smhd", 0, 0, u16(0), u16(0)),
              dinf(),
              box(
                "stbl",
                fullBox("stsd", 0, 0, u32(1), mp4a(audio)),
                stts(audio.frames.length, audio.samplesPerFrame),
                stsc(audio.frames.length),
                stsz(audio.frames.map((frame) => frame.length)),
                stco(audioOffset),
              ),
            ),
          ),
        )
      : new Uint8Array(0);
    return box("moov", mvhd, videoTrak, audioTrak);
  };

  const moovSize = buildMoov(0, 0).length;
  const videoOffset = ftyp.length + moovSize + 8;
  const moov = buildMoov(videoOffset, videoOffset + videoData.length);
  if (moov.length !== moovSize) throw new Error("mp4: moov size changed");
  return concat([ftyp, moov, box("mdat", videoData, audioData)]);
}
