// "Publicar en X": the ready-made post for a traffic light, as in the city's @imtransito account.
// X cannot be filled with an image from a link, so the text goes in the compose link (https://x.com/intent/post)
// and the picture (stored in public/x/) is copied to the clipboard to paste into the post.
// Used by TrafficLightPopup in src/components/FeaturePopup.tsx.

// What a post can say about the thing being published.
export interface PostValues {
  place: string;
  // Accidents only: what the operator picked in the popup ("Carril", "Este"); empty when unknown.
  obstruction: string;
  direction: string;
  // True when Waze has a police report next to the place right now (src/social/policeNearby.ts): the post then
  // says "👮‍♂️ Personal policial en el lugar." The operator deletes the line in X if it does not apply.
  hasPoliceNearby?: boolean;
}

// One of the pictures a post can be published with; `name` is what the miniature says on hover.
export interface PostPicture {
  name: string;
  imageFile: string;
}

export interface XPreset {
  label: string;
  // The short name on the popup button.
  buttonLabel: string;
  buildText: (values: PostValues) => string;
  // The picture, in public/x/.
  imageFile: string;
  // Posts with a choice of pictures: the menu shows their miniatures to pick from (PostMenuList.tsx).
  pictures?: PostPicture[];
}

// How each obstruction option reads in a sentence.
const OBSTRUCTION_PHRASES: Record<string, string> = {
  "Corte total": "Corte total",
  "Media calzada": "Media calzada obstruida",
  "Carril": "Carril obstruido",
  "Dársena de giro": "Dársena de giro obstruida",
  "Tránsito enlentecido": "Tránsito enlentecido",
  "Intersección": "Intersección obstruida",
  "Dos carriles": "Dos carriles obstruidos",
};

const cleanPlace = (place: string): string => place.replace(/\.$/, "");
// The place followed by `ending`, or a single space when there is no place (the blank posts of
// "Herramientas > Publicar en X"), so the operator types the street right after the emoji.
const placeWith = (place: string, ending: string): string => (place.trim() ? cleanPlace(place) + ending : " ");

// Every post ends with this line.
export const CAUTION_LINE: string = "⚠️ Extremar precaución al circular.";
const POLICE_LINE: string = "👮‍♂️ Personal policial en el lugar.";

// Joins the post's paragraphs with a blank line between them: the place line first, then the police line when
// police are near, the preset's own lines, and the caution line last. Empty paragraphs are skipped.
function composePost(placeLine: string, values: PostValues, middleLines: string[] = []): string {
  return [placeLine, values.hasPoliceNearby ? POLICE_LINE : "", ...middleLines, CAUTION_LINE].filter((line: string) => line !== "").join("\n\n");
}

const ATTENTION: XPreset = {
  label: "Atención: demoras, evitar la zona",
  buttonLabel: "Atención",
  buildText: (values) => composePost(`📍 ${cleanPlace(values.place)}`, values, [`Demoras${values.direction ? ` hacia el ${values.direction}` : ""}, evitar la zona.`]),
  imageFile: "atencion.png",
};

// Add more presets to these lists and the popups show a button for each.
export const TRAFFIC_LIGHT_PRESETS: XPreset[] = [
  {
    label: "Semáforo apagado, personal trabajando",
    buttonLabel: "Apagado",
    buildText: (values) => composePost(`🚦 ${placeWith(values.place, ".").trimStart()}`, values, ["Personal se encuentra trabajando en el lugar."]),
    imageFile: "semaforos-apagados.png",
  },
  {
    label: "Semáforos en flash",
    buttonLabel: "Flash",
    buildText: (values) => composePost(`🚦 ${placeWith(values.place, ".").trimStart()}`, values),
    imageFile: "semaforos-en-flash.jpg",
  },
];

export const CRASH_PRESETS: XPreset[] = [
  {
    label: "Siniestro de tránsito",
    buttonLabel: "Siniestro",
    buildText: (values) => {
      const what: string = OBSTRUCTION_PHRASES[values.obstruction] ?? values.obstruction;
      const where: string = values.direction ? ` hacia el ${values.direction}` : "";
      // Blank post: the "✖️" line is left ready for the operator to say what is obstructed.
      if (!values.place.trim() && !what) return composePost("📍 ", values, ["✖️ "]);
      return composePost(`📍 ${cleanPlace(values.place)}`, values, what ? [`✖️ ${what}${where}.`] : []);
    },
    imageFile: "siniestro-de-transito.png",
    pictures: [
      { name: "Amarillo", imageFile: "siniestro-de-transito-amarillo.png" },
      { name: "Rosado", imageFile: "siniestro-de-transito.png" },
      { name: "Bordó", imageFile: "siniestro-de-transito-bordo.png" },
    ],
  },
  ATTENTION,
];

export const SLOW_TRAFFIC_PRESETS: XPreset[] = [
  {
    label: "Tránsito enlentecido",
    buttonLabel: "Enlentecido",
    buildText: (values) => composePost(`📍${placeWith(values.place, ".")}`.replace(/^📍(?! )/, "📍 "), values),
    imageFile: "transito-enlentecido.png",
  },
  ATTENTION,
];

// Street works and closures from "Vía pública": the streets only; the hours are added by hand in X.
export const CLOSED_STREET_PRESETS: XPreset[] = [
  {
    label: "Calles cortadas",
    buttonLabel: "Calles cortadas",
    buildText: (values) => composePost(`📍 ${cleanPlace(values.place)}`, values),
    imageFile: "calles-cortadas.png",
  },
];

// Every kind of post once, in the order of "Herramientas > Publicar en X" (src/components/Sidebar.tsx), which
// publishes them with no street so the operator writes the place in X.
export const ALL_X_PRESETS: XPreset[] = [...CRASH_PRESETS, ...SLOW_TRAFFIC_PRESETS, ...CLOSED_STREET_PRESETS, ...TRAFFIC_LIGHT_PRESETS].filter(
  (preset: XPreset, index: number, list: XPreset[]) => list.indexOf(preset) === index,
);

export const BLANK_POST_VALUES: PostValues = { place: "", obstruction: "", direction: "", hasPoliceNearby: false };

// Sample values for the hover preview of the blank posts (Herramientas > Publicar en X): every line of the post
// shows, icons included, with a made-up place the operator replaces in X.
export const EXAMPLE_POST_VALUES: PostValues = { place: "Av. 18 de Julio y Ejido", obstruction: "Carril", direction: "Este", hasPoliceNearby: true };

// Where a picture of public/x/ is served from, for the miniatures and for the copy.
export const pictureUrl = (imageFile: string): string => `${import.meta.env.BASE_URL}x/${imageFile}`;

// The stored picture as a PNG, which is the only image type the clipboard accepts.
async function loadImage(imageFile: string): Promise<Blob> {
  const response: Response = await fetch(pictureUrl(imageFile));
  if (!response.ok) throw new Error(`imagen ${imageFile} no encontrada`);
  const blob: Blob = await response.blob();
  if (blob.type === "image/png") return blob;
  // A JPEG is redrawn as PNG for the clipboard.
  const bitmap: ImageBitmap = await createImageBitmap(blob);
  const canvas: HTMLCanvasElement = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("imagen vacía"))), "image/png"));
}

// Opens the compose window with the text and copies the picture. Must run from a click. Resolves to true when
// the picture reached the clipboard (otherwise the operator attaches one by hand).
export async function publishOnX(preset: XPreset, values: PostValues, imageFile: string = preset.imageFile): Promise<boolean> {
  const text: string = preset.buildText(values);
  // Started before the window opens: the browser only allows the copy while the click is still current.
  const copying: Promise<void> = navigator.clipboard.write([new ClipboardItem({ "image/png": loadImage(imageFile) })]);
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  try {
    await copying;
    return true;
  } catch {
    return false;
  }
}
