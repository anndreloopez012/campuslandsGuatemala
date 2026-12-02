import type { APIRoute } from "astro";
import { CMS_URL } from "~/lib/academy-campus";

export const prerender = false;

export const GET: APIRoute = async ({ params, request, url }) => {
  const credencial = String(params.credencial ?? "").trim().toUpperCase().slice(0, 40);
  if (!/^[A-Z0-9-]{6,40}$/.test(credencial)) {
    return new Response("Credencial no válida.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }

  const headers = new Headers();
  const range = request.headers.get("range");
  if (range) headers.set("Range", range);
  const download = url.searchParams.get("dl") === "1" ? "?dl=1" : "";

  const upstream = await fetch(`${CMS_URL}/api/academy/diplomas/${encodeURIComponent(credencial)}/pdf${download}`, { headers }).catch(() => null);
  if (!upstream) return new Response("No pudimos conectar con el servidor de diplomas.", { status: 502 });
  if (!upstream.ok) {
    const payload = await upstream.json().catch(() => ({}));
    return new Response(payload?.error?.message || "El PDF de este diploma no está disponible.", {
      status: upstream.status,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const out = new Headers({
    "Cache-Control": "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
  });
  for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "content-disposition"]) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
};
