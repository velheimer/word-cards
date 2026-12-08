import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const CardSchema = z.object({
  word: z.string().describe("The headword, in its dictionary form"),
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
    .describe("Three natural example sentences, easiest first"),
  collocations: z.array(z.string()).describe("Three to five common collocations"),
  synonyms: z.array(z.string()).describe("Up to four synonyms"),
});

export type Card = z.infer<typeof CardSchema>;

const SYSTEM = `You write vocabulary flashcards for an English learner. Everything you write is in English.
Explain the word the way a good teacher would: concrete, vivid, and accurate about real-world usage.
If the input is a phrase or idiom, treat it as the headword. If it is misspelled, use the correct spelling.`;

export class RefusalError extends Error {}

export async function generateCard(apiKey: string, word: string): Promise<Card> {
  const client = new Anthropic({ apiKey });

  const response = await client.beta.messages.parse({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "low", format: betaZodOutputFormat(CardSchema) },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    messages: [{ role: "user", content: `Make a flashcard for: ${word}` }],
  });

  if (response.stop_reason === "refusal") {
    throw new RefusalError(response.stop_details?.explanation ?? "The model declined this word.");
  }
  if (!response.parsed_output) {
    throw new Error(`Could not parse the model output (stop_reason: ${response.stop_reason})`);
  }
  return response.parsed_output;
}
