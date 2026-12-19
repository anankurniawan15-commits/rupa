'use client';
import { useEffect } from 'react';
import { rehydrateAll } from '@/lib/store';
import { useSession } from '@/lib/store/session';
import { db } from '@/lib/store/db';
import { loadRemoteCatalog } from '@/lib/services/product.service';

/**
 * Membaca store persisted dari localStorage setelah mount (hindari hydration mismatch),
 * lalu menyamakan cookie sesi (dibaca proxy.ts) dengan isi store.
 */
export function StoreHydrator() {
  useEffect(() => {
    // Produk katalog dari database (listing penjual) — sekali per muat halaman.
    void loadRemoteCatalog();
    void rehydrateAll().then(() => {
      const { userId, setUser } = useSession.getState();
      const acc = userId ? db().accounts.find((a) => a.id === userId) : null;
      setUser(acc ? acc.id : null, acc?.role);
      // Sesi di browser tanpa sesi server (mis. akun lama yang hanya tersimpan lokal) → keluar.
      if (acc) {
        fetch('/api/auth/me')
          .then((r) => { if (r.status === 401 && useSession.getState().userId === acc.id) setUser(null); })
          .catch(() => {});
      }
    });
  }, []);
  return null;
}
