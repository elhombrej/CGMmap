// ---- The automatic mode of the road signs --------------------------------------------------------------------
// The switch "Modo automático" of "Para publicar", only in the admin site (src/admin/autoSend/). Both functions are called
// from Admin.gs, which checks the token. It is off until an administrator turns it on, and it is the same for every computer.
//
// Today it only turns on the REHEARSAL: the admin site prepares each update and shows it, and nothing is sent to Omnia. The
// key says so on purpose. The version that really sends has to store its switch under another key, so a rehearsal left on
// can never start sending by itself. The dev and the live deployments share these properties.

const AUTO_SEND_KEY = "autosend:rehearsal";

// Answers { isOn, changedAt }. Anything unreadable counts as off.
function readAutoSend() {
  try {
    const stored = JSON.parse(PropertiesService.getScriptProperties().getProperty(AUTO_SEND_KEY) || "null");
    if (stored) return { isOn: stored.isOn === true, changedAt: Number(stored.changedAt) || null };
  } catch (error) {
    console.warn("unreadable automatic mode: " + error.message);
  }
  return { isOn: false, changedAt: null };
}

function saveAutoSend(isOn) {
  if (typeof isOn !== "boolean") return { error: "Falta indicar si el modo automático se prende o se apaga." };
  PropertiesService.getScriptProperties().setProperty(AUTO_SEND_KEY, JSON.stringify({ isOn: isOn, changedAt: Date.now() }));
  return readAutoSend();
}
