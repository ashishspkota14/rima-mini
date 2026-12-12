import './globals.css';
import Nav from './nav';

export const metadata = { title: 'Rima Mini' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Nav />
        <main>{children}</main>
      </body>
    </html>
  );
}
