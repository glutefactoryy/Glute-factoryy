export const metadata = { title: 'Página no encontrada · Glute Factoryy' }

export default function NotFound() {
  return (
    <main style={{
      minHeight: '100vh', background: '#0a0a0a', color: '#fafafa',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      padding: 24, textAlign: 'center',
      fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-mini.svg" alt="Glute Factoryy" style={{ width: 110, maxWidth: '50vw', height: 'auto', marginBottom: 24 }} />
      <div style={{ fontSize: 44, fontWeight: 900, color: '#e58cc4', letterSpacing: '-0.03em', marginBottom: 8 }}>404</div>
      <h1 style={{ fontSize: 20, fontWeight: 800, margin: '0 0 8px' }}>Esta página no existe</h1>
      <p style={{ fontSize: 14, color: '#a8a8a8', lineHeight: 1.6, margin: '0 0 24px', maxWidth: 340 }}>
        Puede que el enlace esté mal escrito o que la página se haya movido.
      </p>
      <a href="/" style={{
        background: 'linear-gradient(135deg, #e58cc4, #c45a9e)', color: '#fff', textDecoration: 'none',
        borderRadius: 12, padding: '13px 26px', fontSize: 15, fontWeight: 700,
        boxShadow: '0 4px 16px rgba(229,140,196,0.28)',
      }}>
        Volver a Glute Factoryy
      </a>
    </main>
  )
}
