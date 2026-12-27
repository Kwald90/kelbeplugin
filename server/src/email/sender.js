// The From line. Mail apps show the part of the address before the @ when there is no name, so a
// sender saved as a bare "no-reply@fishtapehq.com" arrives as "no-reply". Every message gets a name.
import { BRAND } from '../brand.js';

/** Who Fishtape's own email comes from when nobody saved a name. */
export const SYSTEM_SENDER = `${BRAND.name} HQ`;

/** "Fishtape <noreply@x>" -> { name: 'Fishtape', address: 'noreply@x' }. */
export function parseFrom(from) {
  const s = String(from || '').trim();
  const m = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(s);
  if (m) return { name: m[1].trim(), address: m[2] };
  return { name: '', address: /^[^\s<>"]+@[^\s<>"]+$/.test(s) ? s : '' };
}

/** The same address with this name in front of it (the address never changes). */
export function withSenderName(from, name) {
  const { address } = parseFrom(from);
  const clean = String(name || '').replace(/[\r\n"<>\\]/g, '').trim().slice(0, 80);
  if (!address || !clean) return from;
  return /^[A-Za-z0-9 .'-]+$/.test(clean) ? `${clean} <${address}>` : `"${clean}" <${address}>`;
}

/** A sender that has a name keeps it; a bare address gets `fallback`. */
export function ensureSenderName(from, fallback) {
  return parseFrom(from).name ? from : withSenderName(from, fallback);
}
