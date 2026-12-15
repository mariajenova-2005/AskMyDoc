// AskMyDoc "ask" function (Supabase Edge Function, Deno).
// Claude answers ONLY from the user's document. It can call a search_document
// tool, which runs the amd_search hybrid search inside Postgres.
// Needs the secret ANTHROPIC_API_KEY. Without it, the app answers on-device.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-library-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

const RULES = `You are AskMyDoc. You answer using ONLY the sentences of one document. Each sentence has an ID like [S12].
Rules:
- Use only the evidence below, plus anything you find with the search_document tool (at most 3 searches).
- Write 1 to 5 short, plain sentences. End every sentence with the IDs that support it, like: Batteries last about ten years [S8].
- Keep the document's own wording and numbers. No outside knowledge, no markdown, no lists.
- If the document does not contain the answer, reply with exactly: NOT_IN_DOCUMENT`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  const body = await req.json().catch(() => ({}));
  if (body.ping) return json({ ok: true, ai: !!apiKey });
  if (!apiKey) return json({ error: "no_key" }, 503);

  const lib = req.headers.get("x-library-key") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { "x-library-key": lib } },
  });

  // The document must belong to the caller's library (row level security checks this).
  const { data: doc } = await sb.from("amd_documents").select("id,name,sections").eq("id", body.doc_id).maybeSingle();
  if (!doc) return json({ error: "not_found" }, 404);
  const titles: string[] = (doc.sections ?? []).map((s: { title: string }) => s.title);
  const fmt = (s: { n: number; section: number; text: string }) => `[S${s.n}] (${titles[s.section] ?? ""}) ${s.text}`;

  // Evidence: the sentences the app asks for (summary), or a fresh search (question).
  let evidence: { n: number; section: number; text: string }[] = [];
  const question = String(body.question ?? "").slice(0, 500);
  if (Array.isArray(body.ids) && body.ids.length) {
    const ids = body.ids.slice(0, 20).map(Number);
    const { data } = await sb.from("amd_sentences").select("n,section,text").eq("doc_id", doc.id).in("n", ids).order("n");
    evidence = data ?? [];
  } else {
    const { data } = await sb.rpc("amd_search", { p_doc: doc.id, p_q: String(body.query ?? question).slice(0, 500), p_k: 8 });
    evidence = data ?? [];
  }
  const task = body.task === "summary"
    ? "Task: Summarize the whole document in 3 to 5 sentences, covering its main sections."
    : `Question: ${question}`;
  const history = (Array.isArray(body.history) ? body.history.slice(-3) : [])
    .map((h: { q: string; a: string }) => `Q: ${String(h.q).slice(0, 300)}\nA: ${String(h.a).slice(0, 600)}`).join("\n");
  const prompt = `${RULES}\n\nDocument: "${doc.name}". Sections: ${titles.join("; ")}\n` +
    (history ? `Recent conversation:\n${history}\n` : "") +
    `\nEvidence:\n${evidence.map(fmt).join("\n")}\n\n${task}`;

  const tools = [{
    name: "search_document",
    description: "Search the user's document for sentences about a topic. Returns numbered sentences you can cite.",
    input_schema: { type: "object", properties: { query: { type: "string", description: "Words to search for" } }, required: ["query"] },
  }];
  // deno-lint-ignore no-explicit-any
  const messages: any[] = [{ role: "user", content: prompt }];
  const searches: string[] = [];
  const found: number[] = [];

  for (let step = 0; step < 5; step++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: Deno.env.get("AMD_MODEL") ?? "claude-sonnet-5-5", max_tokens: 700, tools, messages }),
    });
    const d = await r.json();
    if (!r.ok) return json({ error: "ai_failed", detail: d?.error?.message ?? String(r.status) }, 502);
    if (d.stop_reason !== "tool_use") {
      // deno-lint-ignore no-explicit-any
      const text = d.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
      return json({ text, searches, found });
    }
    messages.push({ role: "assistant", content: d.content });
    const results = [];
    for (const c of d.content) {
      if (c.type !== "tool_use") continue;
      let out = "Search limit reached. Answer with the evidence you have.";
      if (searches.length < 3) {
        const q = String(c.input?.query ?? "").slice(0, 200);
        searches.push(q);
        const { data, error } = await sb.rpc("amd_search", { p_doc: doc.id, p_q: q, p_k: 6 });
        out = error ? "Search failed." : (data ?? []).map((s: { n: number; section: number; text: string }) => {
          found.push(s.n);
          return fmt(s);
        }).join("\n") || "No matching sentences.";
      }
      results.push({ type: "tool_result", tool_use_id: c.id, content: out });
    }
    messages.push({ role: "user", content: results });
  }
  return json({ error: "too_many_steps" }, 500);
});
