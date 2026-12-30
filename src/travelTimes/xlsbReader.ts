// Reads sheets of an .xlsb workbook (Excel's binary format) in the browser, without loading the file in memory.
//
// The travel times workbook is about 70 MB and its history sheet is almost 500 MB once unzipped, so the usual
// libraries, which build the whole workbook in memory, are not an option. An .xlsb is a zip whose sheets are a list
// of small binary records, so this file unzips one sheet at a time as a stream (the browser's DecompressionStream)
// and hands over its rows one by one. Only the shared texts are kept, as bytes, and each is decoded when a cell uses it.
//
// Used by historyWorkbook.ts, inside the worker historyWorker.ts. Format: [MS-XLSB], sections 2.1.4 and 2.4.

export type CellValue = string | number;

// One row: the values of the columns that were asked for, by column number (A is 0). Empty cells are missing.
export type SheetRow = Map<number, CellValue>;

export interface XlsbWorkbook {
  sheetNames: string[];
  // Calls `onRow` for each row, in order, until it answers false. `rowIndex` is 0 for the first row of the sheet.
  // `columns` limits which cells are decoded. `onProgress` gets the part already read, from 0 to 1.
  readSheet: (sheetName: string, columns: Set<number> | null, onRow: (row: SheetRow, rowIndex: number) => boolean | void, onProgress?: (part: number) => void) => Promise<void>;
}

// Where one file of the zip is and how long it is.
interface ZipEntry {
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  headerOffset: number;
}

// The record types this reader needs.
const RECORD_ROW: number = 0;
const RECORD_CELL_COMPACT_NUMBER: number = 2;
const RECORD_CELL_NUMBER: number = 5;
const RECORD_CELL_TEXT: number = 6;
const RECORD_CELL_SHARED_TEXT: number = 7;
const RECORD_FORMULA_TEXT: number = 8;
const RECORD_FORMULA_NUMBER: number = 9;
const RECORD_SHARED_TEXT: number = 19;
const RECORD_END_SHEET_DATA: number = 146;
const RECORD_SHEET: number = 156;

const ZIP_END_SIGNATURE: number = 0x06054b50;
const ZIP_ENTRY_SIGNATURE: number = 0x02014b50;
const ZIP_END_MAXIMUM_BYTES: number = 65557;
const ZIP_STORED: number = 0;
const ZIP_DEFLATED: number = 8;

const wideTextDecoder: TextDecoder = new TextDecoder("utf-16le");

async function readBytes(blob: Blob): Promise<DataView> {
  return new DataView(await blob.arrayBuffer());
}

// The zip's list of files, which is at its end.
async function readZipEntries(file: Blob): Promise<Map<string, ZipEntry>> {
  const tailStart: number = Math.max(0, file.size - ZIP_END_MAXIMUM_BYTES);
  const tail: DataView = await readBytes(file.slice(tailStart));
  let endOffset: number = tail.byteLength - 22;
  while (endOffset >= 0 && tail.getUint32(endOffset, true) !== ZIP_END_SIGNATURE) endOffset -= 1;
  if (endOffset < 0) throw new Error("not a zip");
  const directorySize: number = tail.getUint32(endOffset + 12, true);
  const directoryStart: number = tail.getUint32(endOffset + 16, true);
  const directory: DataView = await readBytes(file.slice(directoryStart, directoryStart + directorySize));
  const entries: Map<string, ZipEntry> = new Map();
  let offset: number = 0;
  while (offset + 46 <= directory.byteLength && directory.getUint32(offset, true) === ZIP_ENTRY_SIGNATURE) {
    const nameLength: number = directory.getUint16(offset + 28, true);
    const name: string = new TextDecoder().decode(new Uint8Array(directory.buffer, offset + 46, nameLength));
    entries.set(name, {
      compressionMethod: directory.getUint16(offset + 10, true),
      compressedSize: directory.getUint32(offset + 20, true),
      uncompressedSize: directory.getUint32(offset + 24, true),
      headerOffset: directory.getUint32(offset + 42, true),
    });
    offset += 46 + nameLength + directory.getUint16(offset + 30, true) + directory.getUint16(offset + 32, true);
  }
  return entries;
}

// Unzips one file and hands over its bytes piece by piece, until `onChunk` answers false.
async function streamEntry(file: Blob, entry: ZipEntry, onChunk: (chunk: Uint8Array) => boolean | void): Promise<void> {
  const header: DataView = await readBytes(file.slice(entry.headerOffset, entry.headerOffset + 30));
  const dataStart: number = entry.headerOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const packed: ReadableStream<Uint8Array> = file.slice(dataStart, dataStart + entry.compressedSize).stream() as ReadableStream<Uint8Array>;
  if (entry.compressionMethod !== ZIP_STORED && entry.compressionMethod !== ZIP_DEFLATED) throw new Error("unknown compression");
  const unpacked: ReadableStream<Uint8Array> =
    entry.compressionMethod === ZIP_STORED ? packed : packed.pipeThrough(new DecompressionStream("deflate-raw") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader: ReadableStreamDefaultReader<Uint8Array> = unpacked.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (onChunk(value) === false) return void (await reader.cancel());
  }
}

async function readEntry(file: Blob, entry: ZipEntry): Promise<Uint8Array> {
  const bytes: Uint8Array = new Uint8Array(entry.uncompressedSize);
  let length: number = 0;
  await streamEntry(file, entry, (chunk: Uint8Array) => {
    bytes.set(chunk, length);
    length += chunk.length;
  });
  return bytes;
}

// Walks the records of `bytes` and answers how many bytes made whole records; the rest needs the next piece.
// Every record is its type (1 or 2 bytes), its length (1 to 4 bytes, 7 bits each) and its content.
function walkRecords(bytes: Uint8Array, onRecord: (type: number, start: number, length: number) => boolean | void): { usedBytes: number; isStopped: boolean } {
  let offset: number = 0;
  for (;;) {
    let position: number = offset;
    if (position >= bytes.length) break;
    let type: number = bytes[position++];
    if (type & 0x80) {
      if (position >= bytes.length) break;
      type = (type & 0x7f) | ((bytes[position++] & 0x7f) << 7);
    }
    let length: number = 0;
    let isLengthComplete: boolean = false;
    for (let shift: number = 0; shift < 28 && position < bytes.length; shift += 7) {
      const part: number = bytes[position++];
      length |= (part & 0x7f) << shift;
      if (!(part & 0x80) || shift === 21) {
        isLengthComplete = true;
        break;
      }
    }
    if (!isLengthComplete || position + length > bytes.length) break;
    offset = position + length;
    if (onRecord(type, position, length) === false) return { usedBytes: offset, isStopped: true };
  }
  return { usedBytes: offset, isStopped: false };
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// A text written as its length in characters and then two bytes per character.
function decodeWideText(bytes: Uint8Array, view: DataView, start: number): string {
  const characterCount: number = view.getUint32(start, true);
  return wideTextDecoder.decode(bytes.subarray(start + 4, start + 4 + characterCount * 2));
}

// Excel's short form of a number: 30 bits that are an integer or the top of a double, maybe times 100.
const compactNumberView: DataView = new DataView(new ArrayBuffer(8));
function decodeCompactNumber(raw: number): number {
  let value: number;
  if (raw & 2) {
    value = raw >> 2;
  } else {
    compactNumberView.setInt32(0, raw & ~3);
    compactNumberView.setInt32(4, 0);
    value = compactNumberView.getFloat64(0);
  }
  return raw & 1 ? value / 100 : value;
}

// The texts cells point to by number. There are about a million, so they stay as bytes until one is asked for.
async function readSharedTexts(file: Blob, entry: ZipEntry | undefined): Promise<(index: number) => string> {
  if (!entry) return () => "";
  const bytes: Uint8Array = await readEntry(file, entry);
  const view: DataView = viewOf(bytes);
  const starts: number[] = [];
  walkRecords(bytes, (type: number, start: number) => {
    if (type === RECORD_SHARED_TEXT) starts.push(start + 1);   // after one byte of flags
  });
  const decoded: Map<number, string> = new Map();
  return (index: number): string => {
    let text: string | undefined = decoded.get(index);
    if (text === undefined) {
      text = starts[index] === undefined ? "" : decodeWideText(bytes, view, starts[index]);
      decoded.set(index, text);
    }
    return text;
  };
}

// Sheet name -> path of its file in the zip, from the workbook's list and the table that links its ids to files.
async function readSheetPaths(file: Blob, entries: Map<string, ZipEntry>): Promise<Map<string, string>> {
  const workbookEntry: ZipEntry | undefined = entries.get("xl/workbook.bin");
  const linksEntry: ZipEntry | undefined = entries.get("xl/_rels/workbook.bin.rels");
  if (!workbookEntry || !linksEntry) throw new Error("not an xlsb workbook");
  const links: string = new TextDecoder().decode(await readEntry(file, linksEntry));
  const pathById: Map<string, string> = new Map();
  for (const [tag] of links.matchAll(/<Relationship\s[^>]*>/g)) {
    const identifier: string | undefined = /\sId="([^"]*)"/.exec(tag)?.[1];
    const target: string | undefined = /\sTarget="([^"]*)"/.exec(tag)?.[1];
    if (identifier && target) pathById.set(identifier, target.startsWith("/") ? target.slice(1) : "xl/" + target);
  }
  const bytes: Uint8Array = await readEntry(file, workbookEntry);
  const view: DataView = viewOf(bytes);
  const pathBySheet: Map<string, string> = new Map();
  walkRecords(bytes, (type: number, start: number) => {
    if (type !== RECORD_SHEET) return;
    const identifier: string = decodeWideText(bytes, view, start + 8);   // after the visibility and the sheet number
    pathBySheet.set(decodeWideText(bytes, view, start + 12 + identifier.length * 2), pathById.get(identifier) ?? "");
  });
  return pathBySheet;
}

export async function openXlsbWorkbook(file: Blob): Promise<XlsbWorkbook> {
  const entries: Map<string, ZipEntry> = await readZipEntries(file);
  const pathBySheet: Map<string, string> = await readSheetPaths(file, entries);
  const readSharedText: (index: number) => string = await readSharedTexts(file, entries.get("xl/sharedStrings.bin"));

  const readSheet: XlsbWorkbook["readSheet"] = async (sheetName, columns, onRow, onProgress) => {
    const entry: ZipEntry | undefined = entries.get(pathBySheet.get(sheetName) ?? "");
    if (!entry) throw new Error(`no sheet "${sheetName}"`);
    let row: SheetRow = new Map();
    let rowIndex: number = -1;
    let pending: Uint8Array = new Uint8Array(0);
    let readByteCount: number = 0;
    let isStopped: boolean = false;
    // A row ends where the next one starts, or at the end of the sheet's data.
    const finishRow = (): boolean => rowIndex < 0 || onRow(row, rowIndex) !== false;

    await streamEntry(file, entry, (chunk: Uint8Array) => {
      readByteCount += chunk.length;
      let bytes: Uint8Array = chunk;
      if (pending.length) {
        bytes = new Uint8Array(pending.length + chunk.length);
        bytes.set(pending);
        bytes.set(chunk, pending.length);
      }
      const view: DataView = viewOf(bytes);
      const walked = walkRecords(bytes, (type: number, start: number) => {
        if (type === RECORD_ROW) {
          if (!finishRow()) return false;
          row = new Map();
          rowIndex = view.getUint32(start, true);
          return;
        }
        if (type === RECORD_END_SHEET_DATA) {
          finishRow();
          return false;
        }
        if (type < RECORD_CELL_COMPACT_NUMBER || type > RECORD_FORMULA_NUMBER) return;
        const column: number = view.getUint32(start, true);
        if (columns && !columns.has(column)) return;
        const valueStart: number = start + 8;   // after the column and the style
        if (type === RECORD_CELL_NUMBER || type === RECORD_FORMULA_NUMBER) row.set(column, view.getFloat64(valueStart, true));
        else if (type === RECORD_CELL_COMPACT_NUMBER) row.set(column, decodeCompactNumber(view.getInt32(valueStart, true)));
        else if (type === RECORD_CELL_SHARED_TEXT) row.set(column, readSharedText(view.getUint32(valueStart, true)));
        else if (type === RECORD_CELL_TEXT || type === RECORD_FORMULA_TEXT) row.set(column, decodeWideText(bytes, view, valueStart));
      });
      pending = bytes.slice(walked.usedBytes);
      isStopped = walked.isStopped;
      onProgress?.(entry.uncompressedSize ? readByteCount / entry.uncompressedSize : 1);
      return !isStopped;
    });
    if (!isStopped) throw new Error(`sheet "${sheetName}" is cut short`);
  };

  return { sheetNames: [...pathBySheet.keys()], readSheet };
}
