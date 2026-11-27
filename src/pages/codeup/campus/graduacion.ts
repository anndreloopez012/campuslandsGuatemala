import type { APIRoute } from "astro";
import { submitStudentGraduation } from "~/lib/academy-campus";

export const prerender = false;

export const POST: APIRoute = async ({ cookies, request }) => {
  let incoming: FormData;
  try {
    incoming = await request.formData();
  } catch {
    return new Response(JSON.stringify({ error: "Formato de formulario inválido." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const graduationId = Number(incoming.get("graduationId"));
  if (!graduationId) {
    return new Response(JSON.stringify({ error: "Falta identificar el bloque de graduación." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const result = await submitStudentGraduation(cookies, graduationId, incoming);
  if (!result.ok) {
    return new Response(JSON.stringify({ error: result.error }), {
      status: result.status,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ data: result.data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};
