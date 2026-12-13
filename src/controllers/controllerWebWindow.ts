// The window "Abrir web" opens while the map looks for a controller's page (ControllerWebButton in
// src/components/FeaturePopup.tsx). It looks like the map: the dark top bar with "Mapa CGM", a card with a
// spinner, a bar that fills over the time limit, and one line per address that turns green or red as it
// settles, so the operator sees progress instead of a blank window. If neither address answers, the card says
// the controller's web service is down. The window is the map's own (opened empty), so the map writes into it.

import type { AddressState } from "./controllerWeb";
import { ANSWER_TIMEOUT_MILLISECONDS } from "./controllerWeb";
import { iconSvgMarkup } from "../icons";

// Escapes text placed into the window's HTML.
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character: string) => `&#${character.charCodeAt(0)};`);
}

const STYLE: string = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:#f5f5f5;color:#121212;font:400 14px/1.5 "Inter","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
header{height:52px;display:flex;align-items:center;gap:10px;padding:0 16px;background:#121212;color:#fafafa;border-bottom:1px solid #2e2e2e;font-size:15px;font-weight:500}
header .light{font-style:italic;font-weight:300;opacity:.7}
header .mark{width:28px;height:28px;display:grid;place-items:center;border-radius:7px;background:#1f1f1f;color:#38adc2}
main{flex:1;display:grid;place-items:center;padding:24px}
.card{width:min(460px,100%);background:#fff;border:1px solid #e6e6e6;box-shadow:0 20px 40px -20px rgba(18,18,18,.18);padding:28px}
.head{display:flex;align-items:center;gap:14px;margin-bottom:6px}
.spinner{width:34px;height:34px;flex:none;border-radius:50%;border:3px solid #e6e6e6;border-top-color:#38adc2;animation:spin .8s linear infinite}
.state-icon{width:34px;height:34px;flex:none;display:grid;place-items:center;border-radius:50%;color:#fff}
.state-icon.is-down{background:#db2424}
.state-icon.is-found{background:#16a34a}
h1{margin:0;font-size:18px;font-weight:600;letter-spacing:-.01em}
.sub{margin:0 0 18px 48px;color:#666}
.bar{height:4px;background:#e6e6e6;overflow:hidden;margin-bottom:18px}
.bar span{display:block;height:100%;width:0;background:#38adc2;animation:fill var(--duration) linear forwards}
.done .bar span{animation:none;width:100%}
.down .bar span{background:#db2424}
ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
li{display:flex;align-items:center;gap:10px;font-size:13px}
li code{font:12px ui-monospace,Consolas,monospace;color:#444;word-break:break-all}
.dot{width:10px;height:10px;flex:none;border-radius:50%;background:#c4c4c4;animation:pulse 1s ease-in-out infinite}
li.is-answered .dot{background:#16a34a;animation:none}
li.is-silent .dot{background:#db2424;animation:none}
li .note{margin-left:auto;color:#666;white-space:nowrap}
.actions{margin-top:20px;display:none;gap:8px}
.down .actions{display:flex}
button{font:inherit;border:1px solid #121212;background:#121212;color:#fff;padding:8px 14px;cursor:pointer}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes fill{to{width:100%}}
@keyframes pulse{50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.spinner,.dot,.bar span{animation:none}}
`;

const ADDRESS_NOTES: Record<AddressState, string> = { checking: "Probando…", answered: "Responde", silent: "No responde" };

export interface ControllerWebWindow {
  // Marks one address as settled.
  setAddressState: (index: number, state: AddressState) => void;
  // Shows the found state for a moment and goes to the address.
  goTo: (address: string) => void;
  // Shows that no address answered (the controller's web service is down).
  showDown: () => void;
}

// Opens the window (must run inside the click, so the browser allows it) and draws the searching page.
// Returns null when the browser blocked the window.
export function openControllerWebWindow(controllerNumber: string, intersection: string, addresses: string[]): ControllerWebWindow | null {
  const webWindow: Window | null = window.open("", "_blank");
  if (!webWindow) return null;
  const document: Document = webWindow.document;
  document.open();
  document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Controlador ${escapeHtml(controllerNumber)} · Mapa CGM</title><style>${STYLE}</style></head><body>
<header><span class="mark">${iconSvgMarkup("map", 16, 2.2)}</span><span>Mapa CGM<span class="light"> · Web del controlador</span></span></header>
<main><div class="card" id="card" style="--duration:${ANSWER_TIMEOUT_MILLISECONDS}ms">
<div class="head"><div class="spinner" id="indicator"></div><h1 id="title">Buscando la web del controlador ${escapeHtml(controllerNumber)}</h1></div>
<p class="sub" id="subtitle">${escapeHtml(intersection)}</p>
<div class="bar"><span></span></div>
<ul>${addresses.map((address: string, index: number) => `<li id="address-${index}" class="is-checking"><span class="dot"></span><code>${escapeHtml(address)}</code><span class="note">${ADDRESS_NOTES.checking}</span></li>`).join("")}</ul>
<div class="actions"><button type="button" onclick="window.close()">Cerrar ventana</button></div>
</div></main></body></html>`);
  document.close();

  const setAddressState = (index: number, state: AddressState): void => {
    const row: HTMLElement | null = document.getElementById(`address-${index}`);
    if (!row) return;
    row.className = `is-${state}`;
    const note: Element | null = row.querySelector(".note");
    if (note) note.textContent = ADDRESS_NOTES[state];
  };
  const setHead = (iconClass: string, iconName: string, title: string, subtitle: string): void => {
    const indicator: HTMLElement | null = document.getElementById("indicator");
    if (indicator) {
      indicator.className = `state-icon ${iconClass}`;
      indicator.innerHTML = iconSvgMarkup(iconName, 18, 2.4);
    }
    const titleElement: HTMLElement | null = document.getElementById("title");
    if (titleElement) titleElement.textContent = title;
    const subtitleElement: HTMLElement | null = document.getElementById("subtitle");
    if (subtitleElement) subtitleElement.textContent = subtitle;
  };
  return {
    setAddressState,
    goTo: (address: string) => {
      document.getElementById("card")?.classList.add("done");
      setHead("is-found", "check", "Web encontrada, abriendo…", intersection);
      webWindow.setTimeout(() => webWindow.location.replace(address), 400);
    },
    showDown: () => {
      document.getElementById("card")?.classList.add("done", "down");
      setHead("is-down", "wifi-off", `La web del controlador ${controllerNumber} no responde`, `${intersection} · ninguna de las dos direcciones contestó: el servicio web del controlador está caído.`);
    },
  };
}
