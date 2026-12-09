import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';
// Dashboard menyusul (PR2); sampai saat itu halaman utama modul adalah Daily Inspection.
export default function Page() {
  redirect('/inspection'); // basePath '/compressed-air' is added by Next
}
