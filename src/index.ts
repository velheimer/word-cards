import Anthropic from "@anthropic-ai/sdk";
import { generateCard, RefusalError } from "./generate";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ANTHROPIC_API_KEY: string;
  APP_PASSWORD: string;
}

interface CardRow {
  id: number;
  word: string;
  data: string;
  created_at: string;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

const toCard = (row: CardRow) => ({ id: row.id, created_at: row.created_at, ...JSON.parse(row.data) });

async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  if (!env.APP_PASSWORD) return false;
  const header = request.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  // Hash both sides so the comparison is constant-time regardless of length.
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(env.APP_PASSWORD)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  if (!(await isAuthorized(request, env))) return json({ error: "Unauthorized" }, 401);

  const { pathname } = url;
  const method = request.method;

  if (pathname === "/api/cards" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT * FROM cards ORDER BY created_at DESC, id DESC").all<CardRow>();
    return json(results.map(toCard));
  }

  if (pathname === "/api/cards" && method === "POST") {
    const body = await request.json<{ word?: string; replace?: boolean }>().catch(() => ({}) as { word?: string; replace?: boolean });
    const word = body.word?.trim();
    if (!word || word.length > 80) return json({ error: "Enter a word or short phrase (max 80 characters)." }, 400);

    if (!body.replace) {
      const existing = await env.DB.prepare("SELECT * FROM cards WHERE word = ?").bind(word).first<CardRow>();
      if (existing) return json({ ...toCard(existing), existing: true });
    }

    let card;
    try {
      card = await generateCard(env.ANTHROPIC_API_KEY, word);
    } catch (err) {
      if (err instanceof RefusalError) return json({ error: err.message }, 422);
      if (err instanceof Anthropic.RateLimitError) return json({ error: "Rate limited. Try again in a moment." }, 429);
      if (err instanceof Anthropic.AuthenticationError) return json({ error: "Invalid ANTHROPIC_API_KEY." }, 500);
      if (err instanceof Anthropic.APIError) return json({ error: `Claude API error ${err.status}: ${err.message}` }, 502);
      throw err;
    }

    // The model may normalize the headword (spelling, dictionary form), so store under its version.
    const row = await env.DB.prepare(
      `INSERT INTO cards (word, data) VALUES (?, ?)
       ON CONFLICT(word) DO UPDATE SET data = excluded.data
       RETURNING *`,
    )
      .bind(card.word, JSON.stringify(card))
      .first<CardRow>();
    return json(toCard(row!), 201);
  }

  const match = pathname.match(/^\/api\/cards\/(\d+)$/);
  if (match && method === "DELETE") {
    await env.DB.prepare("DELETE FROM cards WHERE id = ?").bind(Number(match[1])).run();
    return json({ ok: true });
  }

  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, url);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
