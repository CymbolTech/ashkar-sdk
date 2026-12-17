import { isIP } from "node:net";
import type { RequestContext } from "./types.js";
import { scrubRequest } from "./scrub.js";

function normalizeAddress(value: string): string {
  return value
    .trim()
    .replace(/^\[/, "")
    .replace(/\](:\d+)?$/, "")
    .replace(/:\d+$/, "");
}

function ipv4ToNumber(value: string): number | undefined {
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return undefined;
  return parts.reduce((result, part) => result * 256 + part, 0);
}

function inCidr(address: string, cidr: string): boolean {
  const [network, bitsText] = cidr.split("/");
  const value = ipv4ToNumber(address);
  const base = ipv4ToNumber(network);
  const bits = Number(bitsText);
  if (value === undefined || base === undefined || !Number.isInteger(bits) || bits < 0 || bits > 32)
    return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) === (base & mask);
}

function trusted(address: string, proxies: string[]): boolean {
  return proxies.some((proxy) => inCidr(address, proxy));
}

export function resolveClientIp(
  peerAddress: string | undefined,
  forwarded: string | undefined,
  trustedProxies: string[] = [],
): string | undefined {
  if (!peerAddress) return undefined;
  const peer = normalizeAddress(peerAddress);
  if (!isIP(peer)) return undefined;
  if (!trusted(peer, trustedProxies)) return peer;
  const candidates = (forwarded ?? "")
    .split(",")
    .map((value) => normalizeAddress(value))
    .filter(Boolean)
    .reverse();
  candidates.push(peer);
  return candidates.find((candidate) => isIP(candidate) && !trusted(candidate, trustedProxies));
}

export function requestContext(
  input: RequestContext,
  _trustedProxies: string[] = [],
): RequestContext {
  const clean = scrubRequest(input);
  return clean.clientIp ? clean : scrubRequest({ ...clean, clientIp: undefined });
}
