// Local stand-in for apps-script/OttoAccounts.gs: says with which shared OTTO account each browser signs in, so two
// computers do not use the same one. server/index.ts passes it every POST. The accounts come from OTTO_ACCOUNTS in .env.

interface OttoAccount {
  userName: string;
  password: string;
}

interface OttoLease {
  holder: string;
  until: number;
  restsUntil: number;
}

interface OttoAccountRequest {
  action?: string;
  holder?: string;
  keeps?: string;
  ended?: string;
  refused?: string;
  release?: boolean;
}

const LEASE_MILLISECONDS: number = 3 * 60000;
const REST_MILLISECONDS: number = 15 * 60000;
const leases: Map<string, OttoLease> = new Map();

function leaseOf(account: OttoAccount): OttoLease {
  const lease: OttoLease = leases.get(account.userName) ?? { holder: "", until: 0, restsUntil: 0 };
  leases.set(account.userName, lease);
  return lease;
}

// The same rules as chooseOttoAccount in apps-script/OttoAccounts.gs, where they are explained.
function chooseAccount(accounts: OttoAccount[], holder: string, request: OttoAccountRequest, now: number): OttoAccount | null {
  const previous: OttoAccount | undefined = accounts.find((account: OttoAccount) => leaseOf(account).holder === holder && leaseOf(account).until > now);
  accounts.forEach((account: OttoAccount) => {
    const lease: OttoLease = leaseOf(account);
    if (lease.holder === holder) lease.until = 0;
    if (request.refused === account.userName && account === previous) lease.restsUntil = now + REST_MILLISECONDS;
  });
  if (request.release) return null;
  const free: OttoAccount[] = accounts.filter((account: OttoAccount) => leaseOf(account).until <= now && leaseOf(account).restsUntil <= now);
  const wanted: string = request.keeps || (previous && previous.userName !== request.ended ? previous.userName : "");
  const chosen: OttoAccount | undefined =
    free.find((account: OttoAccount) => account.userName === wanted) ?? free.find((account: OttoAccount) => account.userName !== request.ended) ?? free[0];
  if (!chosen) return null;
  Object.assign(leaseOf(chosen), { holder, until: now + LEASE_MILLISECONDS });
  return chosen;
}

// The answer to an "ottoAccount" request; undefined for any other.
export function handleOttoAccountRequest(body: unknown): unknown {
  const request = body as OttoAccountRequest;
  if (request.action !== "ottoAccount") return undefined;
  const holder: string = String(request.holder || "");
  if (!/^[\w-]{8,60}$/.test(holder)) return { error: "Pedido inválido." };
  const accounts: OttoAccount[] = JSON.parse(process.env.OTTO_ACCOUNTS || "[]") as OttoAccount[];
  if (!accounts.length) return { error: "El servidor no tiene cuentas de OTTO." };
  const account: OttoAccount | null = chooseAccount(accounts, holder, request, Date.now());
  if (!account) return { userName: null };
  return account.userName === request.keeps ? { userName: account.userName } : account;
}
