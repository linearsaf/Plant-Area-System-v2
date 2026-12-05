import { redirect } from 'next/navigation';
export default function Page() {
  redirect('/login'); // basePath '/auth' is added by Next
}
