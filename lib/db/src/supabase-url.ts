/** Validate the selected project's Session pooler without logging any URI data. */
export function validateSupabaseSessionUrl(uri: string, expectedProject: string): string {
  if (!/^[a-z0-9]{20}$/.test(expectedProject)) {
    throw new Error("DATABASE_URL configuration: BOBLOST_EXPECT_SUPABASE_REF is invalid.");
  }
  let parsed: URL;
  try { parsed = new URL(uri.trim()); }
  catch { throw new Error("DATABASE_URL configuration: invalid URI format. Copy the complete Session pooler URI and URL-encode special password characters."); }
  const errors: string[] = [];
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) errors.push("protocol must be postgres or postgresql");
  if (!parsed.hostname.endsWith(".pooler.supabase.com")) errors.push("host must be the Supabase Session pooler (not the API URL or Direct connection)");
  if (parsed.port !== "5432") errors.push("port must be 5432 (Session pooler, not Transaction pooler)");
  if (parsed.pathname !== "/postgres") errors.push("database path must be /postgres");
  let username = "", password = "";
  try { username = decodeURIComponent(parsed.username); password = decodeURIComponent(parsed.password); }
  catch { errors.push("username or password has malformed percent-encoding"); }
  if (username !== "postgres." + expectedProject) errors.push("user must be postgres.<selected project reference>");
  if (!password || /YOUR-(?:DATABASE-)?PASSWORD/i.test(password)) errors.push("database password is missing or still a placeholder");
  if (errors.length) throw new Error("DATABASE_URL configuration: " + errors.join("; ") + ".");
  // Do not permit URI query parameters to override the verified host or TLS settings.
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}
