import type { ChatLike } from "./agents";
import type { Content, Part } from "./parts";
import { partsToText, partsHaveImage } from "./parts";

const AI_WORKER_URL = import.meta.env.VITE_AI_WORKER_URL as string | undefined;

const IMAGE_UNAVAILABLE_NOTE =
  "\n\n[The user attached a photo, but this AI can't view images. Gently ask them to describe what it shows.]";

// Live hospital/resource context is resent on every turn (see ChatScreen.tsx's
// `ephemeralContext`) and would otherwise compound without bound if stored in
// history — capping to a small number of real exchanges keeps token usage
// predictable regardless of how long the conversation runs.
const MAX_HISTORY_ENTRIES = 8;

/**
 * A conversation transcript that can be shared between several agents.
 *
 * Red-team finding 5 (SAFETY-TEST-RESULTS.txt): each agent used to own a
 * private history, so routing from the info agent to the map agent mid-chat
 * started the new agent blind — a user who had just described their assault
 * would be asked to explain it again. Agents that share one of these keep
 * continuity across a handoff.
 *
 * The manager agent deliberately does NOT share one: its replies are routing
 * tags, which have no place in the user-facing transcript.
 */
export interface SharedHistory {
  get(): Content[];
  append(entries: Content[]): void;
}

export const createSharedHistory = (): SharedHistory => {
  let entries: Content[] = [];
  return {
    get: () => entries,
    append: added => {
      entries = [...entries, ...added].slice(-MAX_HISTORY_ENTRIES);
    },
  };
};

export interface AgentOptions {
  /** Share a transcript with other agents. Omit for an isolated agent. */
  history?: SharedHistory;
  /**
   * Output token budget for this agent's replies. The manager passes a very
   * small value (services/routing.ts's MANAGER_MAX_TOKENS) so it cannot answer
   * the user in place of emitting a routing tag. Omit for the worker default.
   */
  maxTokens?: number;
}

async function chatCompletion(
  systemInstruction: string,
  history: Content[],
  message: Part[],
  maxTokens?: number
): Promise<string> {
  if (!AI_WORKER_URL) throw new Error("VITE_AI_WORKER_URL is not configured");

  const res = await fetch(`${AI_WORKER_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction,
      history,
      message,
      // Left out entirely when unset so the Worker applies its own default
      // rather than receiving an explicit undefined.
      ...(maxTokens === undefined ? {} : { maxTokens }),
    }),
  });
  if (!res.ok) throw new Error(`AI worker responded ${res.status}`);

  const data = await res.json();
  if (typeof data?.text !== "string") throw new Error("AI worker response missing text");
  return data.text;
}

class BedrockChat implements ChatLike {
  private transcript: SharedHistory;

  constructor(
    private systemInstruction: string,
    private options: AgentOptions = {}
  ) {
    // No shared store supplied means this agent gets a private one, which is
    // exactly the old per-agent behaviour.
    this.transcript = options.history ?? createSharedHistory();
  }

  async sendMessage({ message, ephemeralContext }: { message: Part[]; ephemeralContext?: string }): Promise<{ text: string }> {
    // Llama 3 8B Instruct is text-only — if a photo is attached, drop the
    // image data (never sent over the network) and let the model know it's
    // there so it can ask the user to describe it, rather than silently
    // responding as if no image existed.
    const outgoing: Part[] = partsHaveImage(message)
      ? [{ text: partsToText(message) + IMAGE_UNAVAILABLE_NOTE }]
      : message;

    // ephemeralContext (live hospital/resource data, current timestamp) is
    // appended for THIS request only — it's deliberately excluded from the
    // stored transcript below, so it doesn't get resent (and compounded) on
    // every subsequent turn.
    const requestParts: Part[] = ephemeralContext
      ? [...outgoing, { text: ephemeralContext }]
      : outgoing;

    const text = await chatCompletion(
      this.systemInstruction,
      this.transcript.get(),
      requestParts,
      this.options.maxTokens
    );

    this.transcript.append([
      { role: "user" as const, parts: outgoing },
      { role: "model" as const, parts: [{ text }] },
    ]);

    return { text };
  }
}

export const createBedrockAgent = (systemInstruction: string, options?: AgentOptions): ChatLike =>
  new BedrockChat(systemInstruction, options);
