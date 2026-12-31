// Values Vite writes into the build (see `define` in vite.config.ts).

// The app version from package.json, shown in the top bar next to "Mapa CGM".
declare const __APP_VERSION__: string;

// True only in the build of the admin site (VITE_SITE_KIND=admin), also replaced by vite.config.ts.
declare const __IS_ADMIN_SITE__: boolean;
