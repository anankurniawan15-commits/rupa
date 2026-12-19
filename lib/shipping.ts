/**
 * Aturan ongkir simulasi — fungsi murni, dipakai bersama oleh klien (checkout.service) dan server
 * (POST /api/orders menghitung ulang ongkir; angka dari klien tidak dipercaya).
 */
import { JAWA } from '@/lib/data';
import type { ShipOption } from '@/types/order';

export type ShipId = ShipOption['id'];

export function shipOptions(from: string, to: string): ShipOption[] {
  const same = from === to;
  const java = JAWA.indexOf(from) >= 0 && JAWA.indexOf(to) >= 0;
  const base = same ? 9000 : java ? 15000 : 32000;
  return [
    { id: 'reg', label: 'Reguler', cost: base, eta: same ? '1–2 hari' : java ? '2–4 hari' : '4–7 hari' },
    { id: 'exp', label: 'Ekspres', cost: base + 12000, eta: same ? 'besok' : java ? '1–2 hari' : '2–3 hari' },
  ];
}

/** Opsi terpilih (default Reguler). */
export function shipOptionFor(from: string, to: string, id: ShipId | undefined): ShipOption {
  const opts = shipOptions(from, to);
  return opts.find((o) => o.id === (id || 'reg')) || opts[0];
}
