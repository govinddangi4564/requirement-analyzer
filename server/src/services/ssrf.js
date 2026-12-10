import dns from "node:dns/promises";
import net from "node:net";
import { httpError } from "../utils/httpError.js";

const MAX_REDIRECTS = 3;
const MAX_FETCH_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 8000;

function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inCidr4(ipInt, baseIp, maskBits) {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null || ipInt === null) return false;
  const mask = maskBits === 0 ? 0 : (~((1 << (32 - maskBits)) - 1)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

const PRIVATE_V4_RANGES = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // Carrier-grade NAT
  ["127.0.0.0", 8], // Loopback
  ["169.254.0.0", 16], // Link-local / Cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // Reserved
];

export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase().replace(/%.*$/, "");
  if (!ip) return true;

  const ipVersion = net.isIP(ip);
  if (ipVersion === 0) return true;

  if (ipVersion === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) return true;
    return PRIVATE_V4_RANGES.some(([base, bits]) => inCidr4(ipInt, base, bits));
  }

  // IPv6 checks
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice("::ffff:".length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }
  if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true; // fe80::/10 link-local
  if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true; // fc00::/7 unique local
  if (/^ff[0-9a-f]{2}:/i.test(ip)) return true; // ff00::/8 multicast
  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

export async function validateSafeHttpUrl(
  rawUrl,
  { dnsLookup = (host) => dns.lookup(host, { all: true }) } = {}
) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw httpError(400, "Invalid website URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw httpError(400, "Only http:// and https:// URLs are allowed.");
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, "Embedded URL credentials are not allowed.");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".localhost")
  ) {
    throw httpError(403, "Target hostname is restricted for security reasons.");
  }

  // Direct IP literal in URL
  const bareHost = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (net.isIP(bareHost)) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw httpError(403, "Private or loopback IP addresses cannot be fetched.");
    }
    return { url: parsed, resolvedAddresses: [{ address: bareHost, family: net.isIP(bareHost) }] };
  }

  // Resolve-then-check all DNS records to defeat DNS-rebinding & multi-A record bypass
  let records;
  try {
    records = await dnsLookup(hostname);
  } catch {
    throw httpError(400, `Could not resolve hostname "${hostname}".`);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw httpError(400, `No DNS records found for "${hostname}".`);
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec?.address)) {
      throw httpError(403, "Resolved target resolves to a private or restricted IP range.");
    }
  }

  return { url: parsed, resolvedAddresses: records };
}

function htmlToPlainText(html) {
  const titleMatch = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";

  const metaDescMatch = String(html).match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["'][^>]*>/i
  );
  const description = metaDescMatch ? metaDescMatch[1].replace(/\s+/g, " ").trim() : "";

  const cleaned = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(h[1-6]|p|li|tr|div|section|article|br)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    title,
    description,
    text: cleaned.slice(0, 12000),
  };
}

/**
 * Safely fetches a public HTTP/HTTPS webpage with strict SSRF checks on the initial URL
 * and every redirect hop, timeout enforcement, and streaming byte cap.
 */
export async function safeFetchWebsiteSummary(
  rawUrl,
  { dnsLookup, fetchFn = fetch, maxBytes = MAX_FETCH_BYTES, timeoutMs = FETCH_TIMEOUT_MS } = {}
) {
  let currentUrl = String(rawUrl || "").trim();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { url } = await validateSafeHttpUrl(currentUrl, { dnsLookup });

    // Re-check resolved IP immediately before socket open; manual redirects only
    const res = await fetchFn(url.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent": "RequirementAnalyzer-Bot/2.0 (SafeFetch)",
        Accept: "text/html,text/plain,application/xhtml+xml",
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.("location");
      if (!location) {
        throw httpError(502, "Upstream returned redirect without Location header.");
      }
      if (hop === MAX_REDIRECTS) {
        throw httpError(400, "Too many HTTP redirects.");
      }
      currentUrl = new URL(location, url).toString();
      continue;
    }

    if (!res.ok) {
      throw httpError(400, `Failed to fetch website (HTTP ${res.status}).`);
    }

    const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("text/plain") &&
      !contentType.includes("xhtml")
    ) {
      throw httpError(400, "Website URL must return HTML or plain text content.");
    }

    let rawBody = "";
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > maxBytes) {
          reader.cancel?.().catch(() => {});
          rawBody += decoder.decode(value.subarray(0, value.byteLength - (received - maxBytes)), {
            stream: false,
          });
          break;
        }
        rawBody += decoder.decode(value, { stream: true });
      }
    } else {
      rawBody = String(await res.text()).slice(0, maxBytes);
    }

    const parsed = htmlToPlainText(rawBody);
    const summaryParts = [];
    if (parsed.title) summaryParts.push(`Page Title: ${parsed.title}`);
    if (parsed.description) summaryParts.push(`Description: ${parsed.description}`);
    if (parsed.text) summaryParts.push(`Extracted Content:\n${parsed.text}`);

    return {
      url: url.toString(),
      title: parsed.title || url.hostname,
      description: parsed.description,
      extractedText: summaryParts.join("\n\n").trim(),
    };
  }

  throw httpError(400, "Failed to resolve safe URL.");
}
