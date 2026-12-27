import './globals.css';

export const metadata = {
  title: 'RxDesk | Pharmacy workspace',
  description: 'Pharmacy operations workspace'
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
