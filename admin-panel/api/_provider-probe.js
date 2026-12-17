import { lookup } from "node:dns";
import { get } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";

// IANA special-purpose, multicast and reserved ranges. Block whole special-use
// prefixes, including their narrow anycast exceptions, for provider probes.
const blocked = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) {
  blocked.addSubnet(address, bits, "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, bits] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
]) {
  blocked.addSubnet(address, bits, "ipv6");
}

function isPublicAddress(address, family = isIP(address)) {
  if (family === 4 && isIP(address) === 4) return !blocked.check(address, "ipv4");
  return family === 6 && isIP(address) === 6 &&
    globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

function badUrl(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function blockedDestination() {
  return badUrl("Private, loopback, and internal hosts are not allowed.");
}

function publicLookup(hostname, options, callback) {
  lookup(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some(({ address, family }) => !isPublicAddress(address, family))) {
      return callback(blockedDestination());
    }
    // The socket gets only these validated addresses, with no second lookup.
    if (options.all) return callback(null, addresses);
    const { address, family } = addresses[0];
    return callback(null, address, family);
  });
}

export function providerModelsUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw badUrl("Invalid llm_base_url.");
  }
  if (url.protocol !== "https:") throw badUrl("llm_base_url must be an https:// URL.");
  if (url.username || url.password) throw badUrl("llm_base_url must not contain credentials.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host || /(?:^|\.)(?:localhost|local|internal)$/.test(host) ||
      (isIP(host) && !isPublicAddress(host))) {
    throw blockedDestination();
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/models`;
  return url;
}

export function requestProviderModels(url, key, timeoutMs) {
  return new Promise((resolve, reject) => {
    // No shared agent or redirects. Keep the URL host for TLS verification
    // and HTTP routing; only the socket's address lookup is overridden.
    const req = get(url, {
      agent: false,
      lookup: publicLookup,
      rejectUnauthorized: true,
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    }, (res) => {
      const status = res.statusCode;
      if (status < 200 || status > 599) {
        res.destroy();
        return reject(new Error("Invalid provider HTTP status."));
      }
      const noBody = status === 204 || status === 205 || status === 304;
      if (noBody) res.destroy();
      resolve(new Response(noBody ? null : Readable.toWeb(res), {
        status,
        statusText: res.statusMessage,
      }));
    });
    req.on("error", reject);
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      reject(new Error("Unexpected provider protocol upgrade."));
    });
  });
}
