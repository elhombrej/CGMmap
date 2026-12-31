// The shared OTTO accounts (the platform of the bus cameras). OTTO is on the CGM network, which this script cannot reach,
// so the browser signs in (src/busCameras/ottoAccounts.ts) and this file only says with which account: one that no other
// computer with the map is using.
//
// Script Property OTTO_ACCOUNTS: [{"userName", "password"}, …], in order of preference, saved with setupOttoAccounts below.
// Anybody signed in to the map can read what this answers, so never put an administrator's account there.
//
// Each computer borrows an account for OTTO_LEASE_MS and asks again every minute to keep it; one that is turned off stops
// asking and its account is free again. Who has which is in the cache, shared by the live and the test deployments. If the
// cache loses it, each computer gets its own back with its next request.

const OTTO_LEASES_CACHE_KEY = "otto-leases";
const OTTO_LEASE_MS = 3 * 60 * 1000;
// How long nobody is given an account that OTTO did not accept or whose session it closed right away: somebody may be using
// it outside the map, and repeated failures could lock it.
const OTTO_REST_MS = 15 * 60 * 1000;

// POST {"action":"ottoAccount", "holder": "<browser>", …} with a valid token. The other fields are optional:
//   "keeps": userName     the account this browser is using; answers it without the password while it can go on
//   "ended": userName     OTTO closed its session: another account is given, or the same one when no other is free
//   "refused": userName   OTTO did not accept it: nobody gets it for OTTO_REST_MS
//   "release": true       this browser does not need an account any more
// Answers {"userName", "password"}, or {"userName": null} when every account is in use.
function handleOttoAccount(request) {
  const holder = String(request.holder || "");
  if (!/^[\w-]{8,60}$/.test(holder)) return { error: "Pedido inválido." };
  const accounts = JSON.parse(PropertiesService.getScriptProperties().getProperty("OTTO_ACCOUNTS") || "[]");
  if (!accounts.length) return { error: "El servidor no tiene cuentas de OTTO." };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cache = CacheService.getScriptCache();
    const leases = JSON.parse(cache.get(OTTO_LEASES_CACHE_KEY) || "{}");
    const account = chooseOttoAccount(accounts, leases, holder, request, Date.now());
    cache.put(OTTO_LEASES_CACHE_KEY, JSON.stringify(leases), 3600);
    if (!account) return { userName: null };
    return account.userName === request.keeps ? { userName: account.userName } : { userName: account.userName, password: account.password };
  } finally {
    lock.releaseLock();
  }
}

// Picks the account and updates `leases`, {userName: {holder, until, restsUntil}}. The same as in server/ottoAccounts.ts.
function chooseOttoAccount(accounts, leases, holder, request, now) {
  const leaseOf = function (account) { return leases[account.userName] || (leases[account.userName] = { holder: "", until: 0, restsUntil: 0 }); };
  // The one it had until now, before letting go of everything it held.
  const previous = accounts.find(function (account) { return leaseOf(account).holder === holder && leaseOf(account).until > now; });
  accounts.forEach(function (account) {
    const lease = leaseOf(account);
    if (lease.holder === holder) lease.until = 0;
    // Only from the computer that has it, so a late message cannot take the account from the next one.
    if (request.refused === account.userName && account === previous) lease.restsUntil = now + OTTO_REST_MS;
  });
  if (request.release) return null;
  const free = accounts.filter(function (account) { return leaseOf(account).until <= now && leaseOf(account).restsUntil <= now; });
  const wanted = request.keeps || (previous && previous.userName !== request.ended ? previous.userName : "");
  const chosen = free.find(function (account) { return account.userName === wanted; })
    || free.find(function (account) { return account.userName !== request.ended; })
    || free[0];
  if (!chosen) return null;
  leaseOf(chosen).holder = holder;
  leaseOf(chosen).until = now + OTTO_LEASE_MS;
  return chosen;
}

// Saves the shared accounts. Used like setupAuth (Auth.gs): type the real values in the Apps Script editor, pick this
// function, press Run once and put the placeholders back. Never commit them: the repository is public.
function setupOttoAccounts() {
  const accounts = [
    { userName: "PUT_USER_HERE", password: "PUT_PASSWORD_HERE" },
    { userName: "PUT_USER_HERE", password: "PUT_PASSWORD_HERE" },
    { userName: "PUT_USER_HERE", password: "PUT_PASSWORD_HERE" },
  ];
  if (accounts.some(function (account) { return account.userName === "PUT_USER_HERE" || account.password === "PUT_PASSWORD_HERE"; })) {
    throw new Error("Escribí las cuentas de OTTO en setupOttoAccounts antes de ejecutarla (y no las subas al repositorio).");
  }
  PropertiesService.getScriptProperties().setProperty("OTTO_ACCOUNTS", JSON.stringify(accounts));
  Logger.log("Cuentas de OTTO guardadas: " + accounts.length + ".");
}
