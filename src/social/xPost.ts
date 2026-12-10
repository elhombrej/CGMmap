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
}

export interface XPreset {
  label: string;
  // The short name on the popup button.
  buttonLabel: string;
  buildText: (values: PostValues) => string;
  // The picture, in public/x/.
  imageFile: string;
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

const ATTENTION: XPreset = {
  label: "Atención: demoras, evitar la zona",
  buttonLabel: "Atención",
  buildText: ({ place, direction }) => `📍 ${cleanPlace(place)}\n\nDemoras${direction ? ` hacia el ${direction.toLowerCase()}` : ""}, evitar la zona.\n`,
  imageFile: "atencion.png",
};

// Add more presets to these lists and the popups show a button for each.
export const TRAFFIC_LIGHT_PRESETS: XPreset[] = [
  {
    label: "Semáforo apagado, personal trabajando",
    buttonLabel: "Apagado",
    buildText: ({ place }) => `🚦${placeWith(place, ".")}\n\nPersonal se encuentra trabajando en el lugar.\n\nExtremar precaución al circular.`,
    imageFile: "semaforos-apagados.png",
  },
  {
    label: "Semáforos en flash",
    buttonLabel: "Flash",
    buildText: ({ place }) => `🚦${placeWith(place, ".")}\n\n⚠️Extremar la precaución al circular.`,
    imageFile: "semaforos-en-flash.jpg",
  },
];

export const CRASH_PRESETS: XPreset[] = [
  {
    label: "Siniestro de tránsito",
    buttonLabel: "Siniestro",
    buildText: ({ place, obstruction, direction }) => {
      const what: string = OBSTRUCTION_PHRASES[obstruction] ?? obstruction;
      const where: string = direction ? ` hacia el ${direction.toLowerCase()}` : "";
      // Blank post: the "✖️" line is left ready for the operator to say what is obstructed.
      if (!place.trim() && !what) return "📍 \n\n✖️ ";
      return `📍 ${cleanPlace(place)}${what ? `\n\n✖️ ${what}${where}.` : ""}\n`;
    },
    imageFile: "siniestro-de-transito.png",
  },
  ATTENTION,
];

export const SLOW_TRAFFIC_PRESETS: XPreset[] = [
  {
    label: "Tránsito enlentecido",
    buttonLabel: "Enlentecido",
    buildText: ({ place }) => `📍${placeWith(place, ".")}`.replace(/^📍(?! )/, "📍 "),
    imageFile: "transito-enlentecido.png",
  },
  ATTENTION,
];

// Street works and closures from "Vía pública": the streets only; the hours are added by hand in X.
export const CLOSED_STREET_PRESETS: XPreset[] = [
  {
    label: "Calles cortadas",
    buttonLabel: "Calles cortadas",
    buildText: ({ place }) => `📍 ${cleanPlace(place)}`,
    imageFile: "calles-cortadas.png",
  },
];

// Every kind of post once, in the order of "Herramientas > Publicar en X" (src/components/Sidebar.tsx), which
// publishes them with no street so the operator writes the place in X.
export const ALL_X_PRESETS: XPreset[] = [...CRASH_PRESETS, ...SLOW_TRAFFIC_PRESETS, ...CLOSED_STREET_PRESETS, ...TRAFFIC_LIGHT_PRESETS].filter(
  (preset: XPreset, index: number, list: XPreset[]) => list.indexOf(preset) === index,
);

export const BLANK_POST_VALUES: PostValues = { place: "", obstruction: "", direction: "" };

// The stored picture as a PNG, which is the only image type the clipboard accepts.
async function loadImage(imageFile: string): Promise<Blob> {
  const response: Response = await fetch(`${import.meta.env.BASE_URL}x/${imageFile}`);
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
export async function publishOnX(preset: XPreset, values: PostValues): Promise<boolean> {
  const text: string = preset.buildText(values);
  // Started before the window opens: the browser only allows the copy while the click is still current.
  const copying: Promise<void> = navigator.clipboard.write([new ClipboardItem({ "image/png": loadImage(preset.imageFile) })]);
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  try {
    await copying;
    return true;
  } catch {
    return false;
  }
}
