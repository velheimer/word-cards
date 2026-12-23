import Anthropic from "@anthropic-ai/sdk";
import { type Card, generateCard, RefusalError } from "./generate";
import { drawCard, ImageError } from "./image";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  AI: Ai;
  ANTHROPIC_API_KEY: string;
  APP_PASSWORD: string;
}

interface CardRow {
  id: number;
  word: string;
  data: string;
  created_at: string;
  learned: number;
  image_version: number | null;
}

// Lists the picture's version only, so that loading the deck does not read every picture.
const SELECT_CARD =
  "SELECT cards.*, card_images.version AS image_version FROM cards LEFT JOIN card_images ON card_images.card_id = cards.id";

const json = (body: unknown, status = 200) => Response.json(body, { status });

const toCard = (row: CardRow) => ({
  id: row.id,
  created_at: row.created_at,
  learned: row.learned === 1,
  image_version: row.image_version,
  ...(JSON.parse(row.data) as Card),
});

/** Turns the expected generation failures into a response; anything else is rethrown. */
function generationError(err: unknown): Response {
  if (err instanceof RefusalError) return json({ error: err.message }, 422);
  if (err instanceof ImageError) return json({ error: err.message }, 502);
  if (err instanceof Anthropic.RateLimitError) return json({ error: "Rate limited. Try again in a moment." }, 429);
  if (err instanceof Anthropic.AuthenticationError) return json({ error: "Invalid ANTHROPIC_API_KEY." }, 500);
  if (err instanceof Anthropic.APIError) return json({ error: `Claude API error ${err.status}: ${err.message}` }, 502);
  throw err;
}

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
    const { results } = await env.DB.prepare(`${SELECT_CARD} ORDER BY cards.created_at DESC, cards.id DESC`).all<CardRow>();
    return json(results.map(toCard));
  }

  if (pathname === "/api/cards" && method === "POST") {
    const body = await request.json<{ word?: string; replace?: boolean }>().catch(() => ({}) as { word?: string; replace?: boolean });
    const word = body.word?.trim();
    if (!word || word.length > 80) return json({ error: "Enter a word or short phrase (max 80 characters)." }, 400);

    if (!body.replace) {
      const existing = await env.DB.prepare(`${SELECT_CARD} WHERE cards.word = ?`).bind(word).first<CardRow>();
      if (existing) return json({ ...toCard(existing), existing: true });
    }

    let card;
    try {
      card = await generateCard(env.ANTHROPIC_API_KEY, word);
    } catch (err) {
      return generationError(err);
    }

    // The model may normalize the headword (spelling, dictionary form), so store under its version.
    await env.DB.prepare(
      `INSERT INTO cards (word, data) VALUES (?, ?)
       ON CONFLICT(word) DO UPDATE SET data = excluded.data`,
    )
      .bind(card.word, JSON.stringify(card))
      .run();
    const row = await env.DB.prepare(`${SELECT_CARD} WHERE cards.word = ?`).bind(card.word).first<CardRow>();
    return json(toCard(row!), 201);
  }

  const imageMatch = pathname.match(/^\/api\/cards\/(\d+)\/image$/);
  if (imageMatch && method === "GET") {
    const row = await env.DB.prepare("SELECT data FROM card_images WHERE card_id = ?")
      .bind(Number(imageMatch[1]))
      .first<{ data: number[] }>();
    if (!row) return json({ error: "Not found" }, 404);
    // The page asks for ?v=<version>, so a redrawn picture gets a new URL and this one never changes.
    return new Response(new Uint8Array(row.data), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, max-age=31536000, immutable",
        Vary: "Authorization",
      },
    });
  }

  if (imageMatch && method === "POST") {
    const id = Number(imageMatch[1]);
    const row = await env.DB.prepare(`${SELECT_CARD} WHERE cards.id = ?`).bind(id).first<CardRow>();
    if (!row) return json({ error: "Not found" }, 404);

    let picture;
    try {
      picture = await drawCard(env.AI, env.ANTHROPIC_API_KEY, toCard(row));
    } catch (err) {
      return generationError(err);
    }

    // Saves nothing if the card was deleted while the picture was being drawn.
    const saved = await env.DB.prepare(
      `INSERT INTO card_images (card_id, version, scene, data)
       SELECT id, ?, ?, ? FROM cards WHERE id = ?
       ON CONFLICT(card_id) DO UPDATE SET version = excluded.version, scene = excluded.scene, data = excluded.data
       RETURNING version AS image_version`,
    )
      .bind(Date.now(), picture.scene, picture.data, id)
      .first<{ image_version: number }>();
    return saved ? json(saved, 201) : json({ error: "Not found" }, 404);
  }

  const match = pathname.match(/^\/api\/cards\/(\d+)$/);
  if (match && method === "PATCH") {
    const body = await request.json<{ learned?: unknown } | null>().catch(() => null);
    if (typeof body?.learned !== "boolean") return json({ error: "learned must be true or false." }, 400);
    const row = await env.DB.prepare("UPDATE cards SET learned = ? WHERE id = ? RETURNING learned")
      .bind(body.learned ? 1 : 0, Number(match[1]))
      .first<{ learned: number }>();
    return row ? json({ learned: row.learned === 1 }) : json({ error: "Not found" }, 404);
  }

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
