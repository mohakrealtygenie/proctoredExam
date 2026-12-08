import "server-only";

import dns from "node:dns";
import net from "node:net";

/**
 * Looks up the database host so that a flaky local resolver can't take the app down.
 *
 * Home and office routers sometimes fail DNS for several seconds at a time
 * (`getaddrinfo ENOTFOUND`), while the database itself is fine. Each lookup tries,
 * in order:
 *   1. the system resolver (what every other program uses),
 *   2. public resolvers (Cloudflare 1.1.1.1, Google 8.8.8.8),
 *   3. the last addresses that worked for this host (kept for the life of the process).
 * On a hosting platform with healthy DNS only step 1 ever runs.
 */

const RESOLVER_FAILURE = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ETIMEOUT", "ESERVFAIL", "ECONNREFUSED", "ENODATA"]);

const globalForDns = globalThis as unknown as { __proctorLastGoodAddresses?: Map<string, dns.LookupAddress[]> };
const lastGood = (globalForDns.__proctorLastGoodAddresses ??= new Map<string, dns.LookupAddress[]>());

let publicResolver: dns.promises.Resolver | null = null;
function resolver(): dns.promises.Resolver {
  if (!publicResolver) {
    publicResolver = new dns.promises.Resolver({ timeout: 2_000, tries: 2 });
    publicResolver.setServers(["1.1.1.1", "8.8.8.8", "1.0.0.1", "8.8.4.4"]);
  }
  return publicResolver;
}

let lastWarning = 0;
function warn(message: string): void {
  // One line at most every 30 s, so a long outage doesn't flood the log.
  if (Date.now() - lastWarning < 30_000) return;
  lastWarning = Date.now();
  console.warn(`[proctor] ${message}`);
}

async function viaPublicDns(host: string, family: number): Promise<dns.LookupAddress[]> {
  const r = resolver();
  if (family !== 6) {
    const v4 = await r.resolve4(host).catch(() => [] as string[]);
    if (v4.length > 0) return v4.map((address) => ({ address, family: 4 }));
  }
  if (family !== 4) {
    const v6 = await r.resolve6(host).catch(() => [] as string[]);
    if (v6.length > 0) return v6.map((address) => ({ address, family: 6 }));
  }
  return [];
}

async function resolve(host: string, family: number): Promise<dns.LookupAddress[]> {
  let systemError: unknown;
  try {
    const found = await dns.promises.lookup(host, { all: true, family });
    if (found.length > 0) {
      lastGood.set(host, found);
      return found;
    }
  } catch (error) {
    if (!RESOLVER_FAILURE.has((error as { code?: string }).code ?? "")) throw error;
    systemError = error;
  }

  const found = await viaPublicDns(host, family);
  if (found.length > 0) {
    warn(`this computer's DNS could not find ${host}; used public DNS (1.1.1.1 / 8.8.8.8) instead`);
    lastGood.set(host, found);
    return found;
  }

  const cached = lastGood.get(host)?.filter((a: dns.LookupAddress) => family === 0 || a.family === family);
  if (cached && cached.length > 0) {
    warn(`DNS lookup for ${host} failed everywhere; reusing its last known address`);
    return cached;
  }
  throw systemError;
}

function familyOf(options: dns.LookupOptions | number | undefined): number {
  const f = typeof options === "number" ? options : options?.family;
  if (f === 4 || f === "IPv4") return 4;
  if (f === 6 || f === "IPv6") return 6;
  return 0;
}

/** Drop-in replacement for dns.lookup, for net.connect's `lookup` option. */
export const resilientLookup: net.LookupFunction = (hostname, options, callback) => {
  resolve(hostname, familyOf(options)).then(
    (addresses) => {
      if (options?.all) callback(null, addresses);
      else callback(null, addresses[0]!.address, addresses[0]!.family);
    },
    (error: NodeJS.ErrnoException) => callback(error, ""),
  );
};

/** A socket for node-postgres whose host lookups go through resilientLookup. */
export function resilientSocket(): net.Socket {
  const socket = new net.Socket();
  const connect = socket.connect.bind(socket) as (...args: unknown[]) => net.Socket;
  // node-postgres calls socket.connect(port, host).
  socket.connect = ((...args: unknown[]) =>
    typeof args[0] === "number" && typeof args[1] === "string"
      ? connect({ port: args[0], host: args[1], lookup: resilientLookup })
      : connect(...args)) as net.Socket["connect"];
  return socket;
}
