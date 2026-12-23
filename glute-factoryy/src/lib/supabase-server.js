// Helpers servidor para Supabase Auth + RLS (endurecimiento 2026-12-23).
// SIN service_role en Vercel (rediseño 2026-12-23): las rutas /api reenvían
// el JWT del admin y RLS decide; crear/resetear usuarios Auth lo hacen las
// RPC admin_* en Postgres (supabase/hardening/00_usuarios_auth_y_rpc.sql).
export const SB_URL = process.env.SUPABASE_URL || "https://ndaryiybcfgcqrypmpkk.supabase.co";
export const SB_PUBLISHABLE = process.env.SUPABASE_PUBLISHABLE_KEY
  || "sb_publishable_Kl5tM_Lsi9BR7cYCL0DigA_S16rNYn2";

export const cleanEmail = v => String(v || "").trim().toLowerCase();
export const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

// Verifica el JWT de Supabase Auth del header Authorization y que ese
// usuario es un admin enlazado en la tabla admins (lectura con su propio
// JWT: la política admins_admin_all se lo permite solo si es admin).
// Devuelve la ficha admin + token (para reenviarlo a REST/Storage) o null.
export async function verifyAdmin(req) {
  const auth = String(req.headers.get("authorization") || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  try {
    const headers = { apikey: SB_PUBLISHABLE, Authorization: `Bearer ${token}` };
    const r = await fetch(`${SB_URL}/auth/v1/user`, {
      headers, cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return null;
    const user = await r.json().catch(() => null);
    if (!user?.id) return null;
    const q = await fetch(
      `${SB_URL}/rest/v1/admins?auth_user_id=eq.${encodeURIComponent(user.id)}&select=id,name,email,role`,
      { headers, cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!q.ok) return null;
    const rows = await q.json().catch(() => null);
    return Array.isArray(rows) && rows[0] ? { ...rows[0], token } : null;
  } catch {
    return null;
  }
}
