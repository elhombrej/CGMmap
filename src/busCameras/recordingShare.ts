// Passes the recordings of incidents from one computer to another through the Apps Script web app
// (apps-script/Recordings.gs), which only carries them for a few minutes. src/busCameras/useIncidentRecordings.ts calls
// everything here, so every computer gets every recording in the background.

import { postApiJson } from "../api";
import { waitInBackground } from "../backgroundTimer";
import { findFingerprint, type IncidentRecording, type RecordingContents } from "./incidentRecordingStore";
import type { TrackPoint } from "./videoTrack";

// A piece of the video becomes 95 000 characters, which fit in one entry of the server's cache. A multiple of three, so
// the pieces can be turned into text apart.
const PART_BYTES: number = 71250;
const PARTS_PER_REQUEST: number = 20;
// The server takes no more than 300 pieces, and the first one is the track of the bus.
export const LARGEST_SHARED_BYTES: number = 299 * PART_BYTES;
// The other computer finds out in at most SYNC_MILLISECONDS (src/busCameras/useIncidentRecordings.ts) and then uploads.
const ASK_GAP_MILLISECONDS: number = 4000;
const LONGEST_WAIT_MILLISECONDS: number = 4 * 60000;

// One per open page, so two tabs of the same computer are told apart.
const computer: string = crypto.randomUUID();

export interface SharedRecording extends IncidentRecording {
  // Whether a computer that keeps it has the map open now.
  isAvailable: boolean;
}

async function callServer<Answer>(body: object): Promise<Answer> {
  const answer: Answer & { error?: string } = await postApiJson<Answer & { error?: string }>({ computer, ...body });
  if (answer.error) throw new Error(answer.error);
  return answer;
}

// Tells which recordings this computer has. Answers the ones of all the computers, and which to send because somebody
// waits for them.
export function syncRecordings(held: IncidentRecording[]): Promise<{ recordings: SharedRecording[]; toSend: string[] }> {
  return callServer({ action: "recordingSync", held });
}

// Whether this computer may record the incident now, because no other one is doing it. Without an answer it may: two
// recordings are better than none.
export async function claimIncident(incidentIdentifiers: string[]): Promise<boolean> {
  try {
    return (await callServer<{ isGranted: boolean }>({ action: "recordingClaim", incidentIdentifiers })).isGranted;
  } catch {
    return true;
  }
}

function toBase64(piece: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader: FileReader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(piece);
  });
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character: string) => character.charCodeAt(0));
}

export async function sendRecording(identifier: string, { video, track }: RecordingContents): Promise<void> {
  const total: number = Math.ceil(video.size / PART_BYTES) + 1;
  for (let first: number = 0; first < total; first += PARTS_PER_REQUEST) {
    const indexes: number[] = Array.from({ length: Math.min(PARTS_PER_REQUEST, total - first) }, (_unused: unknown, position: number) => first + position);
    const parts: string[] = await Promise.all(indexes.map(async (index: number) => (index === 0 ? JSON.stringify(track) : toBase64(video.slice((index - 1) * PART_BYTES, index * PART_BYTES)))));
    await callServer({ action: "recordingUpload", identifier, first, total, parts });
  }
}

// Asks for a recording of another computer. Resolves to how many pieces there are to download, 0 while they are not there.
export async function askForRecording(identifier: string): Promise<number> {
  return (await callServer<{ parts: number }>({ action: "recordingAsk", identifier })).parts;
}

// Asks for a recording of another computer and waits for it. One that does not arrive whole is refused.
export async function fetchSharedRecording({ identifier, fingerprint }: SharedRecording): Promise<RecordingContents> {
  const askedAt: number = Date.now();
  let total: number = 0;
  while (!total) {
    if (Date.now() - askedAt > LONGEST_WAIT_MILLISECONDS) throw new Error("La otra computadora no respondió");
    total = await askForRecording(identifier);
    if (!total) await waitInBackground(ASK_GAP_MILLISECONDS);
  }
  const parts: string[] = [];
  while (parts.length < total) parts.push(...(await callServer<{ parts: string[] }>({ action: "recordingDownload", identifier, first: parts.length, total })).parts);
  const [track, ...video] = parts;
  const contents: RecordingContents = { track: JSON.parse(track) as TrackPoint[], video: new Blob(video.map(fromBase64), { type: "video/mp4" }) };
  if (fingerprint && (await findFingerprint(contents.video)) !== fingerprint) throw new Error("La grabación llegó dañada");
  return contents;
}
