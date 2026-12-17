import { tiktokVerificationContent } from "@/lib/tiktok-verification";

export async function GET(_request: Request, context: { params: Promise<{ verification: string }> }) {
  const { verification } = await context.params;
  const content = tiktokVerificationContent(verification);
  if (!content) return new Response("Not found", { status: 404 });
  return new Response(content, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
