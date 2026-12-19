import { EmptyState } from '@/components/ui/Boxes';
import { ButtonLink } from '@/components/ui/Button';

/** Tampilan "Produk tidak ditemukan" — dipakai not-found.tsx dan detail produk dari database. */
export function ProductNotFound() {
  return (
    <div className="page wrap">
      <EmptyState
        icon="searchMinus"
        title="Produk tidak ditemukan"
        actions={<ButtonLink href="/jelajahi">Jelajahi Produk</ButtonLink>}
      >
        Listing ini mungkin sudah dihapus penjual atau tautannya salah.
      </EmptyState>
    </div>
  );
}
