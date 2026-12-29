import { COMBOS, MEDIA_COMBOS, getEffectiveRouter, corsHeaders } from "../lib/router.mjs";

export async function GET() {
  const { providers } = await getEffectiveRouter();
  const activeProviders = Object.entries(providers)
    .filter(([, cfg]) => Boolean(cfg.apiKey || !cfg.env || process.env[cfg.env]))
    .map(([id]) => id);
  return Response.json(
    {
      ok: true,
      service: "orbe-gateway",
      combos: ["auto", ...Object.keys(COMBOS), ...Object.keys(MEDIA_COMBOS)],
      activeProviders
    },
    { headers: corsHeaders() }
  );
}
