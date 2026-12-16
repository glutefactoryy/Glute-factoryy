export const metadata = {
  metadataBase: new URL('https://www.glutefactoryy.com'),
  title: 'Glute Factoryy',
  description: 'Plataforma de seguimiento personalizado de Glute Factoryy: tu dieta, tu rutina y tu reporte semanal en un solo sitio.',
  applicationName: 'Glute Factoryy',
  manifest: '/manifest.webmanifest',
  openGraph: {
    title: 'Glute Factoryy',
    description: 'Tu dieta, tu rutina y tu reporte semanal en un solo sitio.',
    type: 'website',
    locale: 'es_ES',
    siteName: 'Glute Factoryy',
    images: [{ url: '/icon-512.png', width: 512, height: 512, alt: 'Glute Factoryy' }],
  },
  twitter: {
    card: 'summary',
    title: 'Glute Factoryy',
    description: 'Tu dieta, tu rutina y tu reporte semanal en un solo sitio.',
    images: ['/icon-512.png'],
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '192x192', type: 'image/x-icon' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  appleWebApp: { capable: true, title: 'Glute Factoryy', statusBarStyle: 'black-translucent' },
}
export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0a0a0a',
}
export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <head>
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Glute Factoryy" />
        <meta name="theme-color" content="#0a0a0a" />
      </head>
      <body style={{ margin: 0, background: '#0a0a0a' }}>{children}</body>
    </html>
  )
}
