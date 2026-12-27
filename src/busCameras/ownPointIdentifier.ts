// How the identifier of an operator's own point (src/busCameras/ownPoints.ts) is told apart from the one of a Waze
// report. In a file of its own because the store of the recordings needs it too.

export const OWN_POINT_PREFIX: string = "own-point-";

export function isOwnPoint(identifier: string): boolean {
  return identifier.startsWith(OWN_POINT_PREFIX);
}
