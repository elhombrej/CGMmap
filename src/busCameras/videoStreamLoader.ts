// Downloads the live video for mpegts.js, in place of its own loader. That one, in Chrome and Edge, only closes a
// connection when the next piece of video arrives, so a frozen video would keep its connection open, and the browser
// allows six per server for all the cameras. This one closes it at once.
// src/busCameras/busVideoPlayer.ts gives it to every player it makes.

import type Mpegts from "mpegts.js";

type MpegtsLibrary = typeof Mpegts;

// A function because mpegts.js, which has the base class, only loads with the first video.
// `onBytes` sees the download too, before the player.
export function createVideoStreamLoader(mpegts: MpegtsLibrary, onBytes: (bytes: Uint8Array) => void): Mpegts.CustomLoaderConstructor {
  return class VideoStreamLoader extends mpegts.BaseLoader {
    private readonly abortController: AbortController = new AbortController();

    constructor() {
      super("video-stream-loader");
      // Small pieces are handed over together, as with the library's own loader.
      this._needStash = true;
    }

    destroy(): void {
      this.abort();
      super.destroy();
    }

    abort(): void {
      this.abortController.abort();
    }

    open(dataSource: Mpegts.MediaSegment, range: Mpegts.Range): void {
      void this.download(dataSource.url ?? "", range.from);
    }

    private async download(videoUrl: string, firstByte: number): Promise<void> {
      const { signal } = this.abortController;
      let receivedLength: number = 0;
      this._status = mpegts.LoaderStatus.kConnecting;
      try {
        const response: Response = await fetch(videoUrl, { signal, cache: "no-store", referrerPolicy: "no-referrer-when-downgrade" });
        if (!response.ok || !response.body) {
          this.fail(mpegts.LoaderErrors.HTTP_STATUS_CODE_INVALID, response.status, response.statusText);
          return;
        }
        this._status = mpegts.LoaderStatus.kBuffering;
        const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (signal.aborted) return;
          if (done) break;
          const byteStart: number = firstByte + receivedLength;
          receivedLength += value.byteLength;
          onBytes(value);
          this.onDataArrival(value.buffer as ArrayBuffer, byteStart, receivedLength);
        }
        this._status = mpegts.LoaderStatus.kComplete;
        this.onComplete(firstByte, firstByte + receivedLength - 1);
      } catch (error) {
        // Closing the video ends here too, and is not an error.
        if (!signal.aborted) this.fail(mpegts.LoaderErrors.EXCEPTION, -1, error instanceof Error ? error.message : String(error));
      }
    }

    private fail(errorType: string, code: number, message: string): void {
      this._status = mpegts.LoaderStatus.kError;
      this.onError(errorType as unknown as Mpegts.LoaderErrors, { code, msg: message });
    }
  };
}
