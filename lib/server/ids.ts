import 'server-only';
/** Pembuat ID acak (crypto) — tidak bergantung pada hitungan baris, jadi bebas tabrakan praktis. */
import { randomBytes, randomInt } from 'node:crypto';

const B36 = '0123456789abcdefghijklmnopqrstuvwxyz';

export function randomBase36(len: number): string {
  const bytes = randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += B36[bytes[i] % 36];
  return s;
}

export function randomDigits(len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += String(randomInt(10));
  return s;
}

/** "UPL-2610-K3F9QZ" — huruf grup ("-A", "-B", …) ditambahkan pemanggil. */
export function orderBaseId(now = new Date()): string {
  const yymm = String(now.getFullYear() % 100).padStart(2, '0') + String(now.getMonth() + 1).padStart(2, '0');
  return `UPL-${yymm}-${randomBase36(6).toUpperCase()}`;
}

export const paymentId = () => 'PAY-' + randomBase36(10).toUpperCase();
export const reportId = () => 'RPT-' + randomBase36(8).toUpperCase();
export const disputeId = () => 'DSP-' + randomBase36(8).toUpperCase();
export const listingId = () => 'L' + Date.now() + randomDigits(4);
export const addressId = () => 'a' + Date.now() + randomDigits(4);
