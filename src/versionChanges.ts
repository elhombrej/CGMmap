// What changed in each version of the map, written for the operators. The information button beside the version in the
// top bar (src/components/TopBar.tsx) opens this list in src/components/VersionChangesDialog.tsx, and vite.config.ts
// warns during the build when the version in package.json has no entry here.
//
// Every new version edits this file in the same commit that changes package.json:
//   - A new feature version (2.75.0) adds an entry at the top.
//   - A correction (2.75.1) updates the `version` and the `date` of the entry it corrects, and changes its text or adds
//     a line only when the operators will notice the difference.
//
// The page and the repository are public: write short sentences in Spanish, in the operators' words, and leave out
// addresses of servers, accounts, and anything about security or how the map works inside.

export interface VersionChanges {
  // The same number as in package.json.
  version: string;
  // The day it was published, as "2026-12-29".
  date: string;
  changes: string[];
}

// Newest first. The list starts with 2.72.0, the first version the operators had not received when it was added.
export const VERSION_CHANGES: VersionChanges[] = [
  {
    version: "2.90.7",
    date: "2027-01-01",
    changes: [
      "Detalle tiene el mismo orden para todo: el lugar, los avisos en una sola fila, los datos y todos los botones abajo.",
      "El pulgar arriba a la derecha muestra el apoyo de otros conductores al reporte, de 0 a 10 según Waze.",
      "En Notificaciones, las etiquetas muestran solo el estado. Quién lo marcó y a qué hora se ve al pasar el mouse, también en Detalle.",
      "“OTTO disponible” aparece en Notificaciones cuando un bus con cámara va hacia el incidente.",
      "En Detalle, los buses con cámara se abren y se cierran. Si ninguno va hacia el punto, al abrir se ven las líneas que pasan.",
      "Los encabezados de Capas, Detalle y Notificaciones son más bajos, para dejar más lugar.",
      "“Agregar al reporte” ya no está en Detalle: los incidentes se agregan desde el reporte, que ahora también ofrece las congestiones.",
      "En el reporte, “Agregar” se abre y se cierra con una flecha al principio, como en Detalle, y cada fila muestra solo el texto que se entrega.",
      "En “Validar planes”, el botón “Copiar correo” ahora se llama “Copiar excepciones”. Copia lo mismo que antes.",
      "Ya no aparecen los mensajes para iniciar sesión en OTTO: “Buses OTTO” se conecta solo.",
      "En Detalle, “Copiar fila” está a la derecha de “Copiar información”.",
      "“Copiar información” ya no repite la calle en los semáforos con falla y otros reportes de Waze. En los semáforos tampoco dice que obstruyen una dirección.",
      "Cuando alguien publica un incidente en X, Detalle dice “Publicado” para todos.",
    ],
  },
  {
    version: "2.89.0",
    date: "2027-01-01",
    changes: [
      "En el detalle de un siniestro o un vehículo detenido, si el tipo de obstrucción es “Carril”, elegís si son 1 o 2 carriles. Viene en 1.",
      "“Copiar información” dice cuántos carriles obstruye y hacia dónde, por ejemplo “obstruye 2 carriles al Norte”. En el reporte, los vehículos detenidos también lo dicen.",
    ],
  },
  {
    version: "2.88.0",
    date: "2026-12-31",
    changes: [
      "En Detalle podés cambiar un vehículo detenido a accidente, o un accidente a vehículo detenido. Cambia para todos: en el mapa, en los avisos y en el reporte.",
      "“Copiar fila” de un vehículo detenido ya trae “No” en la columna Redes.",
      "En “Tiempos de viaje”, “Copiar reporte” pega los tiempos en Excel como 11:22 en los dos turnos, y ya no como 0:11:22.",
    ],
  },
  {
    version: "2.87.0",
    date: "2026-12-31",
    changes: [
      "Cuando un controlador vuelve a funcionar, su marca de Encendido o Apagado se quita sola. Si se cae de nuevo aparece sin marca, para volver a verificarlo.",
      "En el detalle del controlador se ven las marcas de las caídas anteriores de hoy, solo como información.",
      "Si un controlador está caído y nadie lo marcó, el mapa avisa cuando un bus con cámara va hacia ahí, para que puedas verlo. El aviso termina al marcarlo Encendido o Apagado. Se apaga en “Buses OTTO”.",
    ],
  },
  {
    version: "2.86.0",
    date: "2026-12-31",
    changes: [
      "En el detalle de un siniestro, el aviso dice solo si publicar en X es requerido o no.",
      "Las líneas que pasan por el punto ahora se ven en la sección de los buses, también en los vehículos detenidos y cuando ningún bus con cámara va hacia ahí.",
    ],
  },
  {
    version: "2.85.0",
    date: "2026-12-31",
    changes: [
      "Votá cómo se debería llamar la aplicación, abajo a la derecha del mapa. Podés proponer otro nombre, cambiar tu voto y ver quién votó cada uno. Se abre al entrar y se cierra con el mismo botón.",
    ],
  },
  {
    version: "2.84.0",
    date: "2026-12-31",
    changes: [
      "“Buses OTTO” inicia sesión solo, con una cuenta compartida que no esté usando otra computadora.",
      "En las opciones de “Buses OTTO” hay una sección nueva, “Cuenta de OTTO”: dice qué cuenta estás usando y te deja entrar con la tuya.",
    ],
  },
  {
    version: "2.83.1",
    date: "2026-12-31",
    changes: [
      "Los controladores y “Validar planes” funcionan sin abrir Omnia antes: el mapa inicia sesión solo, también si alguien la cierra.",
    ],
  },
  {
    version: "2.82.0",
    date: "2026-12-30",
    changes: [
      "En el reporte, la afectación de cada siniestro dice qué obstruye y hacia dónde, por ejemplo “Obstruye 2 carriles al Norte”. Son dos listas y ya vienen completas con lo que muestra el mapa.",
      "La dirección y el tipo de obstrucción de un siniestro son los mismos en el mapa y en el reporte, para todos: si alguien los cambia en un lugar, cambian en el otro.",
    ],
  },
  {
    version: "2.81.1",
    date: "2026-12-30",
    changes: [
      "“Tiempos de viaje” tiene una pestaña nueva, “Configuración”: soltá ahí la planilla de tiempos de viaje (.xlsb) y el histórico se actualiza para todos.",
      "En el detalle de un incidente, “Dirección” viene con una sola: Norte, Sur, Este u Oeste. Si afecta a dos, se elige de la lista. También aparece en los incidentes que Waze ya retiró.",
    ],
  },
  {
    version: "2.80.0",
    date: "2026-12-30",
    changes: [
      "En el reporte, el motivo de cada semáforo apagado se elige de una lista: UTE, Falla de Antel, Hurto de cables, Siniestrado, Corte programado o Problema de cableado. Con “Otro…” se escribe uno distinto.",
    ],
  },
  {
    version: "2.79.0",
    date: "2026-12-30",
    changes: [
      "Tiempos de viaje: los minutos a publicar usan el histórico actualizado, con datos hasta el 4 de diciembre de 2026. Antes llegaba hasta diciembre de 2025.",
    ],
  },
  {
    version: "2.77.0",
    date: "2026-12-30",
    changes: [
      "Las demoras avisan solo en las calles por donde pasan ómnibus. En el mapa se siguen viendo todas. Se cambia en las opciones de “Waze”, en “Avisar demoras”.",
    ],
  },
  {
    version: "2.76.0",
    date: "2026-12-29",
    changes: [
      "Con el mapa alejado al máximo, las cámaras se ocultan; al acercar un poco, aparecen. Se cambia en “Capas”, en las opciones de “Cámaras”.",
    ],
  },
  {
    version: "2.75.6",
    date: "2026-12-29",
    changes: [
      "Si vuelven a reportar en el mismo lugar algo que ya se había retirado, cuenta como un incidente nuevo: avisa otra vez y no arrastra las marcas anteriores.",
      "“Agregar al reporte” aparece de lunes a viernes, hasta las 18:00. El documento sigue disponible siempre.",
      "“Reporte de comunicación” se abre en “Documento”. Los tiempos de viaje se cargan solos, y al descargar se toman los últimos.",
    ],
  },
  {
    version: "2.74.0",
    date: "2026-12-29",
    changes: [
      "Al lado de la versión, un botón muestra los cambios de cada una.",
      "El mapa se actualiza solo: cuando hay una versión nueva, avisa y se recarga en un minuto. Si tenés cámaras de buses abiertas, espera a que las cierres.",
    ],
  },
  {
    version: "2.73.0",
    date: "2026-12-29",
    changes: [
      "En Detalle, “Marcar como retirado” avisa a todos que un siniestro o un vehículo detenido ya no está. En los semáforos de Waze, el botón es “Ya funciona”.",
      "Si marcaste un siniestro o un vehículo detenido por error, tocá “Deshacer” en el mismo botón.",
      "Lo que Waze retira sale solo del mapa y del reporte.",
      "Lo que marcás a mano sale del reporte y queda más claro en el mapa durante 10 minutos, por si hay que deshacerlo.",
    ],
  },
  {
    version: "2.72.0",
    date: "2026-12-29",
    changes: [
      "“Reporte de comunicación” tiene una pestaña nueva, “Documento”, con el reporte de tránsito de las 16:45 y las 17:30.",
      "El documento es uno solo para todos los operadores y se descarga en Word o PDF.",
      "Con “Agregar al reporte”, en Detalle, sumás un incidente al documento.",
      "El panel del reporte se puede agrandar o achicar.",
    ],
  },
];
