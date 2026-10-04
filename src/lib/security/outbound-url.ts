import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Outbound request guard for server-side fetches to user-supplied URLs (SSRF).
 *
 * Two layers:
 * 1. `validateOutboundUrl` - scheme allowlist plus a pre-flight DNS check, so
 *    obviously bad targets get a clear 400.
 * 2. `sendGuardedRequest` - performs the request with `http`/`https.request` and a
 *    `lookup` hook that classifies the address actually used for the connection,
 *    which closes the DNS-rebinding window between check and connect. Redirects
 *    are never followed.
 */

const blockList = new BlockList();

// IPv4. BlockList also matches IPv4-mapped IPv6 (`::ffff:a.b.c.d`) against these.
blockList.addSubnet("0.0.0.0", 8, "ipv4"); // "this network" / unspecified
blockList.addSubnet("10.0.0.0", 8, "ipv4"); // private
blockList.addSubnet("100.64.0.0", 10, "ipv4"); // carrier-grade NAT
blockList.addSubnet("127.0.0.0", 8, "ipv4"); // loopback
blockList.addSubnet("169.254.0.0", 16, "ipv4"); // link-local / cloud metadata
blockList.addSubnet("172.16.0.0", 12, "ipv4"); // private
blockList.addSubnet("192.0.0.0", 24, "ipv4"); // IETF protocol assignments
blockList.addSubnet("192.168.0.0", 16, "ipv4"); // private
blockList.addSubnet("198.18.0.0", 15, "ipv4"); // benchmarking
blockList.addSubnet("224.0.0.0", 4, "ipv4"); // multicast
blockList.addAddress("255.255.255.255", "ipv4"); // broadcast

// IPv6.
blockList.addAddress("::", "ipv6"); // unspecified
blockList.addAddress("::1", "ipv6"); // loopback
blockList.addSubnet("64:ff9b::", 96, "ipv6"); // NAT64 (can embed internal IPv4)
blockList.addSubnet("fc00::", 7, "ipv6"); // unique local
blockList.addSubnet("fe80::", 10, "ipv6"); // link-local
blockList.addSubnet("fec0::", 10, "ipv6"); // site-local (deprecated)
blockList.addSubnet("ff00::", 8, "ipv6"); // multicast

function normalizeAddress(address: string) {
  let value = address.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }
  const zoneIndex = value.indexOf("%");
  if (zoneIndex !== -1) {
    value = value.slice(0, zoneIndex);
  }
  return value;
}

/** True when `address` must not be contacted. Anything that is not a valid IP is blocked. */
export function isBlockedAddress(address: string): boolean {
  const normalized = normalizeAddress(address);
  const family = isIP(normalized);
  if (family === 4) {
    return blockList.check(normalized, "ipv4");
  }
  if (family === 6) {
    return blockList.check(normalized, "ipv6");
  }
  return true;
}

export type OutboundUrlRejection = "invalid_url" | "protocol_not_allowed" | "host_not_allowed" | "host_unresolvable";

export type OutboundUrlValidation = { ok: true; url: URL } | { ok: false; reason: OutboundUrlRejection };

export type ResolveAll = (hostname: string) => Promise<LookupAddress[]>;

const defaultResolveAll: ResolveAll = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true }, (error, addresses) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(addresses);
    });
  });

/** Hostname as used for DNS/connect (brackets stripped from IPv6 literals). */
function connectHostname(url: URL) {
  return normalizeAddress(url.hostname);
}

export async function validateOutboundUrl(
  raw: string,
  resolveAll: ResolveAll = defaultResolveAll,
): Promise<OutboundUrlValidation> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "protocol_not_allowed" };
  }

  const hostname = connectHostname(url);
  if (!hostname) {
    return { ok: false, reason: "invalid_url" };
  }

  if (isIP(hostname)) {
    return isBlockedAddress(hostname) ? { ok: false, reason: "host_not_allowed" } : { ok: true, url };
  }

  let addresses: LookupAddress[];
  try {
    addresses = await resolveAll(hostname);
  } catch {
    return { ok: false, reason: "host_unresolvable" };
  }

  if (addresses.length === 0) {
    return { ok: false, reason: "host_unresolvable" };
  }

  if (addresses.some((entry) => isBlockedAddress(entry.address))) {
    return { ok: false, reason: "host_not_allowed" };
  }

  return { ok: true, url };
}

export class OutboundAddressBlockedError extends Error {
  readonly code = "EOUTBOUNDBLOCKED";

  constructor(hostname: string) {
    super(`Outbound connection to ${hostname} is not allowed`);
    this.name = "OutboundAddressBlockedError";
  }
}

type RawLookup = (
  hostname: string,
  options: LookupOptions & { all: true },
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

const defaultRawLookup: RawLookup = (hostname, options, callback) => dnsLookup(hostname, options, callback);

/**
 * `lookup` hook for `net`/`http`/`https` that rejects the connection when any
 * resolved address is blocked. Supports both the single-address and `all: true`
 * callback forms (Node uses `all: true` with `autoSelectFamily`).
 */
export function createGuardedLookup(rawLookup: RawLookup = defaultRawLookup): LookupFunction {
  return (hostname, options, callback) => {
    rawLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        callback(error, "", undefined);
        return;
      }

      if (!addresses || addresses.length === 0) {
        const notFound: NodeJS.ErrnoException = new Error(`No addresses found for ${hostname}`);
        notFound.code = "ENOTFOUND";
        callback(notFound, "", undefined);
        return;
      }

      if (addresses.some((entry) => isBlockedAddress(entry.address))) {
        callback(new OutboundAddressBlockedError(hostname), "", undefined);
        return;
      }

      if (options.all) {
        callback(null, addresses);
        return;
      }

      const [first] = addresses;
      callback(null, first.address, first.family);
    });
  };
}

export type GuardedRequestInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /** Maximum response bytes buffered; the rest is discarded. Default 64 KiB. */
  maxResponseBytes?: number;
  lookup?: LookupFunction;
};

export type GuardedResponse = {
  status: number;
  body: string;
};

/**
 * Sends one HTTP(S) request without following redirects, re-checking the
 * connect address through the guarded `lookup` hook. Rejects with
 * `OutboundAddressBlockedError` when the target resolves to a blocked address.
 */
export function sendGuardedRequest(url: URL, init: GuardedRequestInit = {}): Promise<GuardedResponse> {
  const hostname = connectHostname(url);
  // Node skips `lookup` for IP literals, so classify them here.
  if (isIP(hostname) && isBlockedAddress(hostname)) {
    return Promise.reject(new OutboundAddressBlockedError(hostname));
  }

  const transport = url.protocol === "https:" ? https : url.protocol === "http:" ? http : null;
  if (!transport) {
    return Promise.reject(new Error(`Unsupported protocol ${url.protocol}`));
  }

  const maxBytes = init.maxResponseBytes ?? 64 * 1024;

  return new Promise<GuardedResponse>((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: init.method ?? "GET",
        headers: init.headers,
        signal: init.signal,
        lookup: init.lookup ?? createGuardedLookup(),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        response.on("data", (chunk: Buffer) => {
          if (received >= maxBytes) {
            return;
          }
          const slice = chunk.subarray(0, maxBytes - received);
          chunks.push(slice);
          received += slice.length;
        });
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        });
        response.on("error", reject);
      },
    );

    request.on("error", reject);
    if (init.body !== undefined) {
      request.write(init.body);
    }
    request.end();
  });
}
