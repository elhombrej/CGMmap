# Publishing CGM Conector to the browser stores

The extension lives in `extension/`. Operators use Edge, so the main target is **Microsoft Edge Add-ons**.
The **Chrome Web Store** is optional: Edge can install from it too, but Edge Add-ons is free and native.

## 1. Build the package

```bash
npm run package:extension-store
```

This writes `dist/cgm-conector-store.zip` with `manifest.json` at the root of the zip, which the stores require.
(`npm run package:extension` is the other zip: the one the map offers for manual install, with a folder inside.)

Every new upload needs a higher `"version"` in `extension/manifest.json` than the one already in the store.

## 2. Edge Add-ons (recommended)

1. Sign up for the Microsoft Edge program at <https://partner.microsoft.com/dashboard/microsoftedge/overview> (free).
2. **Create new extension** and upload `dist/cgm-conector-store.zip`.
3. **Availability**: choose **Hidden**. Only people with the link can find and install it; it does not show up in search.
   Markets: Uruguay (or all).
4. **Properties**: category *Productivity*. Privacy policy: **Yes**, URL
   `https://elhombrej.github.io/CGMmap/conector-privacidad.html` (live once this change reaches `main`).
5. **Store listings** (Spanish, then optionally English): paste the texts below. Store logo: `store-listing/logo-300.png`.
   Screenshots are optional; a capture of the map with "CGM Conector conectado" in the left panel works.
6. **Submit**, pasting the reviewer notes below in *Notes for certification*. Review usually takes a few business days.

Once it is published, its page is `https://microsoftedge.microsoft.com/addons/detail/<id>`. Send that link to the team,
and to switch the map's install hint to the store link (`src/components/ConnectorSection.tsx`).

## 3. Chrome Web Store (optional)

Register at <https://chrome.google.com/webstore/devconsole> (one-time US$5 fee). Upload the same zip, visibility
**Unlisted**, fill the *Privacy practices* tab with the justifications below, certify that no user data is collected,
and add at least one 1280×800 screenshot.

## Alternative: push it from IT

If the IMM manages Edge with group policy, IT can force-install the extension on every operator PC with
`ExtensionInstallForcelist` using the store ID. Nobody has to install anything, and updates arrive by themselves.

---

## Listing texts

**Name:** CGM Conector

**Short description (up to 132 characters):**
Deja al Mapa CGM leer la intranet de la Intendencia: Vía pública y controladores Omnia.

**Description:**

> CGM Conector es la extensión de uso interno del Mapa CGM, la herramienta de los operadores del Centro de Gestión de la Movilidad.
>
> Algunas herramientas de la intranet de la Intendencia (Vía pública, controladores Omnia) no se pueden leer desde una página web. Con esta extensión instalada, el Mapa CGM las lee y las muestra en el mapa.
>
> - Solo funciona en las páginas del Mapa CGM.
> - Solo puede leer las direcciones de la intranet que tiene permitidas.
> - No guarda datos, no lleva estadísticas y no envía nada a terceros.
>
> Hace falta estar en la red de la Intendencia (o en la VPN) y tener la sesión abierta en las herramientas que se consultan.

## Permission justifications

**Host permissions (`intranet.imm.gub.uy`, `10.210.0.106`, `10.210.0.107`):**
The Mapa CGM page cannot read these internal sites because they do not allow cross-origin requests. The extension
fetches only these addresses, and only when the Mapa CGM page asks for them; any other address is refused.

**Content script (`elhombrej.github.io/CGMmap/*`, `localhost:5173`):**
Runs only on the Mapa CGM page (and its local development server) to pass the map's requests to the extension and
return the answers. It does not read or change any other site.

**Single purpose:** Let the Mapa CGM web page read the Intendencia de Montevideo intranet tools it displays.

**Remote code:** None. All code ships in the package.

**Data use:** No user data is collected, stored or sent anywhere.

## Notes for the reviewers

> This is an internal tool for traffic operators of the Intendencia de Montevideo (Uruguay). It only does something on
> https://elhombrej.github.io/CGMmap/ and only reaches hosts on the Intendencia's internal network
> (intranet.imm.gub.uy and 10.210.0.x), which are not reachable from outside it, so its data cannot be shown from a
> test machine. On the map page you can confirm it is detected: the left panel, section "CGM Conector", shows
> "CGM Conector 1.2.0 conectado". The extension stores nothing and sends nothing to any other server.
