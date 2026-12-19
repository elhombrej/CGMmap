// The web address in a camera's description or fields, when it has one. My Maps writes it after a label on its own
// line ("Puesto<br>https://anteltv.com.uy/play/2sthc"), so it is found anywhere in the text, not only at the start.
// Returned without the trailing "#" or punctuation My Maps sometimes keeps. Empty when there is none.
export function findCameraLink(camera: { descriptionHtml: string; extraFields: Array<[string, string]> }): string {
  const texts: string[] = [camera.descriptionHtml, ...camera.extraFields.map(([, value]) => value)];
  for (const text of texts) {
    const match: RegExpMatchArray | null = text.match(/https?:\/\/[^\s<>"']+/i);
    if (match) return match[0].replace(/&amp;/g, "&").replace(/[#.,;:)\]]+$/, "");
  }
  return "";
}
