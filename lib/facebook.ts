import { env } from "./runtime";

export const FACEBOOK_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS facebook_oauth_states (
    state TEXT PRIMARY KEY, owner_id TEXT NOT NULL, brand TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS facebook_accounts (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, brand TEXT NOT NULL, page_id TEXT NOT NULL, page_name TEXT NOT NULL,
    instagram_user_id TEXT NOT NULL, encrypted_page_token TEXT NOT NULL, token_expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(owner_id, brand)
  )`,
];

export async function ensureFacebookTables(db: D1Database) {
  for (const sql of FACEBOOK_TABLES_SQL) await db.prepare(sql).run();
}



/**
 * Facebook Login usa el identificador de la app de Meta, que no es el de "Instagram API with Instagram Login".
 * FACEBOOK_APP_ID/FACEBOOK_APP_SECRET tienen prioridad; los de Instagram quedan como respaldo para instalaciones antiguas.
 */
export function facebookAppCredentials() {
  const appId = env.FACEBOOK_APP_ID || env.INSTAGRAM_APP_ID || "";
  const appSecret = env.FACEBOOK_APP_SECRET || env.INSTAGRAM_APP_SECRET || "";
  return appId && appSecret ? { appId, appSecret, configId: env.FACEBOOK_LOGIN_CONFIG_ID || "" } : null;
}

type PageCandidate = { id: string; name: string; access_token?: string; instagram_business_account?: { id?: string; username?: string } };
type InstagramCandidate = { brand: string; instagram_user_id: string; username: string; professional_id?: string };

/**
 * Empareja cada cuenta de Instagram conectada con la Página de Facebook vinculada (por id o, si no coincide, por usuario).
 * Instagram Login guarda un id propio de la app; la Página informa el id profesional (user_id), así que se aceptan los dos.
 */
export function matchPagesToInstagram<P extends PageCandidate, I extends InstagramCandidate>(pages: P[], accounts: I[]) {
  const matches: Array<{ account: I; page: P }> = [];
  for (const account of accounts) {
    const username = account.username.trim().toLowerCase();
    const ids = new Set([account.instagram_user_id, account.professional_id].filter(Boolean));
    const page = pages.find(item => item.access_token && ids.has(item.instagram_business_account?.id ?? ""))
      ?? pages.find(item => item.access_token && Boolean(username) && item.instagram_business_account?.username?.trim().toLowerCase() === username);
    if (page) matches.push({ account, page });
  }
  return matches;
}
