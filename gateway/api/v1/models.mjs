import { COMBOS, MEDIA_COMBOS, checkAuth, corsHeaders } from "../../lib/router.mjs";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function GET(request) {
  const auth = checkAuth(request);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status, headers: corsHeaders() });
  const now = Math.floor(Date.now() / 1000);
  const data = ["auto", ...Object.keys(COMBOS), ...Object.keys(MEDIA_COMBOS)].map((id) => ({
    id,
    object: "model",
    created: now,
    owned_by: "orbe-gateway"
  }));
  return Response.json({ object: "list", data }, { headers: corsHeaders() });
}
