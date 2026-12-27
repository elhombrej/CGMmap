// Takes the video frames out of a live FLV download, as the camera made them. src/busCameras/cameraRecorder.ts feeds it
// the same bytes that mpegts.js plays, so recording costs no second connection and no compression.

export interface VideoFrame {
  codec: "avc" | "hevc";
  // What a player needs before the first frame (the avcC or hvcC box of an MP4).
  description: Uint8Array;
  isKey: boolean;
  // Milliseconds in the clock of the stream.
  decodedAt: number;
  // How much later than `decodedAt` it is shown.
  shownDelay: number;
  data: Uint8Array;
}

const FILE_HEADER_LENGTH: number = 9;
const TAG_HEADER_LENGTH: number = 11;
// After the file header and after every tag comes the length of the previous one.
const PREVIOUS_LENGTH: number = 4;
const VIDEO_TAG: number = 9;

function readThreeBytes(bytes: Uint8Array, position: number): number {
  return (bytes[position] << 16) | (bytes[position + 1] << 8) | bytes[position + 2];
}

function readSignedThreeBytes(bytes: Uint8Array, position: number): number {
  return (readThreeBytes(bytes, position) << 8) >> 8;
}

export class FlvVideoReader {
  private pending: Uint8Array = new Uint8Array(0);
  private isPastFileHeader: boolean = false;
  private codec: VideoFrame["codec"] = "avc";
  private description: Uint8Array | null = null;

  constructor(private readonly onFrame: (frame: VideoFrame) => void) {}

  push(bytes: Uint8Array): void {
    const available: Uint8Array = new Uint8Array(this.pending.length + bytes.length);
    available.set(this.pending);
    available.set(bytes, this.pending.length);
    let position: number = 0;
    if (!this.isPastFileHeader) {
      if (available.length < FILE_HEADER_LENGTH + PREVIOUS_LENGTH) {
        this.pending = available;
        return;
      }
      position = new DataView(available.buffer).getUint32(5) + PREVIOUS_LENGTH;
      this.isPastFileHeader = true;
    }
    while (available.length - position >= TAG_HEADER_LENGTH) {
      const dataLength: number = readThreeBytes(available, position + 1);
      const dataStart: number = position + TAG_HEADER_LENGTH;
      if (available.length < dataStart + dataLength + PREVIOUS_LENGTH) break;
      if ((available[position] & 0x1f) === VIDEO_TAG) {
        // The highest byte of the time comes after the other three.
        const decodedAt: number = available[position + 7] * 0x1000000 + readThreeBytes(available, position + 4);
        // A copy: the player may give away the memory of the original.
        this.readVideoTag(available.slice(dataStart, dataStart + dataLength), decodedAt);
      }
      position = dataStart + dataLength + PREVIOUS_LENGTH;
    }
    this.pending = available.slice(position);
  }

  // Both ways of writing H.264 and H.265 in FLV: the old one with a codec number, and the extended one with its name.
  private readVideoTag(tag: Uint8Array, decodedAt: number): void {
    if (tag.length < 5) return;
    const isExtended: boolean = (tag[0] & 0x80) !== 0;
    const isKey: boolean = ((tag[0] >> 4) & 0x07) === 1;
    let packetType: number;
    let codec: VideoFrame["codec"];
    if (isExtended) {
      const codecName: string = String.fromCharCode(...tag.subarray(1, 5));
      if (codecName !== "avc1" && codecName !== "hvc1") return;
      codec = codecName === "avc1" ? "avc" : "hevc";
      packetType = tag[0] & 0x0f;
    } else {
      const codecNumber: number = tag[0] & 0x0f;
      if (codecNumber !== 7 && codecNumber !== 12) return;
      codec = codecNumber === 7 ? "avc" : "hevc";
      packetType = tag[1];
    }
    if (packetType === 0) {
      this.codec = codec;
      this.description = tag.subarray(5);
      return;
    }
    // Type 3 is a frame of the extended way that leaves out the delay.
    const hasDelay: boolean = packetType === 1;
    if ((!hasDelay && !(isExtended && packetType === 3)) || !this.description) return;
    const delayPosition: number = isExtended ? 5 : 2;
    const dataPosition: number = isExtended && hasDelay ? 8 : 5;
    if (tag.length <= dataPosition) return;
    this.onFrame({
      codec: this.codec, description: this.description, isKey, decodedAt,
      shownDelay: hasDelay ? readSignedThreeBytes(tag, delayPosition) : 0,
      data: tag.subarray(dataPosition),
    });
  }
}
