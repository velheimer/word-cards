import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const CardSchema = z.object({
  word: z.string().describe("The headword, in its dictionary form"),
  forms: z
    .array(z.string())
    .describe(
      "The headword and all of its inflected forms, irregular ones included, e.g. run, runs, ran, running. For a phrase, inflect the whole phrase, e.g. come up with, comes up with, came up with, coming up with. Never a synonym",
    ),
  part_of_speech: z.string().describe("e.g. noun, verb, adjective; list several if common"),
  pronunciation: z.string().describe("IPA, General American"),
  definition: z.string().describe("A short, plain-English definition of the most common sense"),
  frequency: z.object({
    level: z.enum(["very common", "common", "moderate", "uncommon", "rare"]),
    cefr: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]),
    note: z
      .string()
      .describe("One sentence on where and how often native speakers use it (spoken vs. written, formal vs. casual)"),
  }),
  image: z.object({
    emoji: z.string().describe("One or two emoji that evoke the word"),
    core: z
      .string()
      .describe("The core image behind the word: the single mental picture that connects all of its senses"),
    nuance: z.string().describe("How it feels compared with near-synonyms"),
  }),
  examples: z
    .array(
      z.object({
        sentence: z.string(),
        context: z.string().describe("A few words on the situation, e.g. 'casual conversation', 'news'"),
      }),
    )
    .describe("Three natural example sentences, easiest first, each containing the headword or an inflected form of it"),
  collocations: z.array(z.string()).describe("Three to five common collocations"),
  synonyms: z.array(z.string()).describe("Up to four synonyms"),
});

type GeneratedCard = z.infer<typeof CardSchema>;

/** `forms` is only used to check the examples, so it is not part of the saved card. */
export type Card = Omit<GeneratedCard, "forms">;

const SYSTEM = `You write vocabulary flashcards for an English learner. Everything you write is in English.
Explain the word the way a good teacher would: concrete, vivid, and accurate about real-world usage.
If the input is a phrase or idiom, treat it as the headword. If it is misspelled, use the correct spelling.
Every example sentence must contain the headword itself (inflected forms are fine), never a synonym in its place.
Use correct, natural grammar throughout, and check each field before you finish.`;

export class RefusalError extends Error {}

// Stand-ins in idioms ("make up one's mind") that a real sentence replaces with other words.
const PLACEHOLDERS = new Set(["one's", "oneself", "someone", "someone's", "somebody", "something", "sb", "sth"]);

const normalize = (text: string) => text.replace(/[\u2018\u2019]/g, "'").toLowerCase();

/** Returns the example sentences that contain no form of the headword. */
export function examplesMissingHeadword(card: Pick<GeneratedCard, "word" | "forms" | "examples">): string[] {
  const patterns = [card.word, ...card.forms].flatMap((form) => {
    const all = normalize(form).split(/\s+/).filter(Boolean);
    const fixed = all.filter((token) => !PLACEHOLDERS.has(token));
    const tokens = (fixed.length ? fixed : all).map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (!tokens.length) return [];
    // Allow a few words in between, for separable phrases such as "turn the light off".
    return [new RegExp(`(?<![\\p{L}\\p{N}])${tokens.join("(?:\\s+\\S+){0,4}?\\s+")}(?![\\p{L}\\p{N}])`, "u")];
  });
  return card.examples
    .map((example) => example.sentence)
    .filter((sentence) => !patterns.some((pattern) => pattern.test(normalize(sentence))));
}

/** Generates a card, retrying once if an example sentence does not use the headword. */
export async function generateCard(apiKey: string, word: string): Promise<Card> {
  const client = new Anthropic({ apiKey });
  const prompt = `Make a flashcard for: ${word}`;

  let best = await requestCard(client, prompt);
  const missing = examplesMissingHeadword(best);
  if (missing.length) {
    console.warn(`Retrying "${word}": ${missing.length} example(s) without the headword`);
    try {
      const retry = await requestCard(
        client,
        `${prompt}\n\nAn earlier draft was rejected because these examples do not contain the headword:\n${missing.map((m) => `- ${m}`).join("\n")}`,
      );
      if (examplesMissingHeadword(retry).length <= missing.length) best = retry;
    } catch (err) {
      // The first card is still usable, so keep it rather than failing the request.
      console.warn(`Retry for "${word}" failed`, err);
    }
  }

  const { forms: _forms, ...card } = best;
  return card;
}

async function requestCard(client: Anthropic, prompt: string): Promise<GeneratedCard> {
  const response = await client.beta.messages.parse({
    model: "claude-haiku-5-5",
    max_tokens: 16000,
    output_config: { effort: "medium", format: betaZodOutputFormat(CardSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: prompt }],
  });

  if (response.stop_reason === "refusal") {
    throw new RefusalError(response.stop_details?.explanation ?? "The model declined this word.");
  }
  if (!response.parsed_output) {
    throw new Error(`Could not parse the model output (stop_reason: ${response.stop_reason})`);
  }
  return response.parsed_output;
}
