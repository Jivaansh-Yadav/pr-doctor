/**
 * OpenAI-compatible chat client. Pure factory: the transport is injected, so core stays offline and
 * tests never touch the network. Works with OpenAI, OpenRouter, Groq or a Cloudflare AI gateway.
 */

import { z } from "zod";
import type { LlmClient } from "./types.js";

const chatResponseSchema = z
  .object({
    choices: z
      .array(
        z
          .object({
            message: z
              .object({
                content: z.union([
                  z.string(),
                  z.array(z.object({ text: z.string().optional() }).passthrough()),
                ]),
              })
              .passthrough(),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();

export interface OpenAiCompatibleOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function createLlmClient(options: OpenAiCompatibleOptions): LlmClient {
  const baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const defaultTimeout = options.timeoutMs ?? 30_000;

  return {
    async complete({ system, user, timeoutMs }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs ?? defaultTimeout);
      try {
        const response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${options.apiKey}`,
          },
          body: JSON.stringify({
            model: options.model,
            temperature: 0,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            response_format: { type: "json_object" },
          }),
          signal: controller.signal,
        });

        if (!response.ok) throw new Error(`LLM request failed with status ${response.status}`);

        const parsed = chatResponseSchema.safeParse(await response.json());
        if (!parsed.success) throw new Error("LLM response did not match the chat completions shape");

        const content = parsed.data.choices[0]?.message.content;
        const text = Array.isArray(content)
          ? content.map((part) => part.text ?? "").join("")
          : content;
        if (typeof text !== "string" || text.trim().length === 0) {
          throw new Error("LLM response contained no text");
        }
        return text;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new Error("LLM request timed out");
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
