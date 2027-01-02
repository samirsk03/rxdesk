import './globals.css';

export const metadata = {
  title: 'RxDesk — Pharmacy Operations',
  description: 'A secure pharmacy workspace with pharmacist-reviewed prescription workflows.'
};

export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}
