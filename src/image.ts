import Anthropic from "@anthropic-ai/sdk";
import { type Card, RefusalError } from "./generate";

const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

const SCENE_SYSTEM = `You write prompts for an image model that illustrates English vocabulary flashcards.
Describe one concrete, everyday, family-friendly scene that makes the meaning of the word obvious at a glance.
For an abstract word, show an ordinary situation where someone would use the word, not a metaphor. For example, for "subtle": a person holding up two shirts in almost the same shade of blue, looking closely from one to the other.
Use only visible things and actions, one single moment, and at most two people, fully clothed. Show the whole scene from a medium distance with people's heads and feet in the frame, never a close-up of hands or objects.
Do not mention writing, signs, labels, screens, or an art style. Reply with the scene only, in one or two sentences, under 45 words.`;

// The style goes first: at the end of the prompt, the model sometimes ignores it and draws a photo.
const drawPrompt = (scene: string) =>
  `Flat vector illustration for a children's picture book, clean rounded shapes, soft warm pastel colors, plain light background, wide shot with full figures inside the frame. ${scene} Hand-drawn cartoon style, not a photograph, no text, no letters.`;

export class ImageError extends Error {}

async function describeScene(apiKey: string, card: Card): Promise<string> {
  const client = new Anthropic({ apiKey });
  const response = await client.messages.create({
    model: "claude-haiku-5-5",
    max_tokens: 4000,
    output_config: { effort: "low" },
    system: SCENE_SYSTEM,
    messages: [
      { role: "user", content: `Word: ${card.word}\nMeaning: ${card.definition}\nExample: ${card.examples[0]?.sentence ?? ""}` },
    ],
  });
  if (response.stop_reason === "refusal") {
    throw new RefusalError(response.stop_details?.explanation ?? "The model declined to draw this word.");
  }
  const scene = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  if (!scene) throw new ImageError(`No scene was written (stop_reason: ${response.stop_reason}).`);
  return scene;
}

/** Draws a JPEG for the card: Claude picks the scene, and an image model on Workers AI draws it. */
export async function drawCard(ai: Ai, apiKey: string, card: Card): Promise<{ scene: string; data: Uint8Array }> {
  const scene = await describeScene(apiKey, card);
  let image: string | undefined;
  try {
    ({ image } = await ai.run(IMAGE_MODEL, { prompt: drawPrompt(scene), steps: 4 }));
  } catch (err) {
    console.error(`Drawing "${card.word}" failed`, err);
    throw new ImageError("The picture could not be drawn. The daily free limit may be used up; try again later.");
  }
  if (!image) throw new ImageError("The image model returned no picture.");
  return { scene, data: Uint8Array.from(atob(image), (c) => c.charCodeAt(0)) };
}
