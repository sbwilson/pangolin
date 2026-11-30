import { rowInterpretOutputSchema } from "@pangolin/app";
import { type MockServer, startMockLlm } from "@pangolin/mock-llm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AnthropicAdapter } from "./anthropic.ts";
import {
  LlmMalformedJsonError,
  LlmRateLimitError,
  LlmRefusalError,
  LlmTimeoutError,
  LlmValidationError,
} from "./errors.ts";
import { OpenAiAdapter } from "./openai.ts";
import { zodToJsonSchema } from "./schema-converter.ts";

const categoriseSchema = z.object({
  suggestions: z.array(
    z.object({
      index: z.number(),
      payee_name: z.string(),
      website_domain: z.string().optional(),
      category_id: z.string(),
      confidence: z.number(),
    }),
  ),
});

const invalidSchema = z.object({
  nonExistentField: z.string(),
});

describe("zodToJsonSchema", () => {
  it("converts a Zod schema to a clean JSON Schema object without $schema", () => {
    const jsonSchema = zodToJsonSchema(categoriseSchema);

    expect(jsonSchema).not.toHaveProperty("$schema");
    expect(jsonSchema.type).toBe("object");
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.properties).toBeDefined();
    expect(jsonSchema.required).toEqual(["suggestions"]);
  });
});

describe("LLM Provider Contract Tests", () => {
  let server: MockServer;

  beforeAll(async () => {
    server = await startMockLlm({ port: 0 });
  });

  afterAll(async () => {
    await server.close();
  });

  describe.each([
    {
      name: "OpenAiAdapter",
      factory: (options?: { timeoutMs?: number; model?: string; strictJsonSchema?: boolean }) =>
        new OpenAiAdapter({
          baseUrl: server.url,
          model: options?.model ?? "mock-ok",
          timeoutMs: options?.timeoutMs,
          strictJsonSchema: options?.strictJsonSchema,
        }),
    },
    {
      name: "AnthropicAdapter",
      factory: (options?: { timeoutMs?: number; model?: string }) =>
        new AnthropicAdapter({
          baseUrl: server.url,
          model: options?.model ?? "mock-ok",
          timeoutMs: options?.timeoutMs,
        }),
    },
  ])("$name", ({ factory }) => {
    it("returns validated typed output and usage for mock-ok", async () => {
      const adapter = factory({ model: "mock-ok" });
      const response = await adapter.generateStructured({
        schemaName: "categorise",
        schemaDescription: "Categorises bank transactions",
        schema: categoriseSchema,
        prompt: "Categorise Woolworths transaction",
      });

      expect(response.data.suggestions).toHaveLength(1);
      expect(response.data.suggestions[0]?.payee_name).toBe("Woolworths");
      expect(response.data.suggestions[0]?.website_domain).toBe("woolworths.com.au");
      expect(response.data.suggestions[0]?.category_id).toBe("groceries");
      expect(response.data.suggestions[0]?.confidence).toBe(0.92);
      expect(response.usage.promptTokens).toBe(412);
      expect(response.usage.completionTokens).toBe(38);
      expect(response.usage.totalTokens).toBe(450);
      expect(response.model).toBe("mock-ok");
    });

    it("throws LlmRateLimitError with retryAfterSeconds for mock-rate-limit", async () => {
      const adapter = factory({ model: "mock-rate-limit" });

      await expect(
        adapter.generateStructured({
          schemaName: "categorise",
          schema: categoriseSchema,
          prompt: "Categorise transaction",
        }),
      ).rejects.toThrow(LlmRateLimitError);

      try {
        await adapter.generateStructured({
          schemaName: "categorise",
          schema: categoriseSchema,
          prompt: "Categorise transaction",
        });
        expect.unreachable("should have thrown LlmRateLimitError");
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(LlmRateLimitError);
        const rateLimitError = error as LlmRateLimitError;
        expect(rateLimitError.retryAfterSeconds).toBe(2);
      }
    });

    it("throws LlmRefusalError with refusalReason for mock-refusal", async () => {
      const adapter = factory({ model: "mock-refusal" });

      await expect(
        adapter.generateStructured({
          schemaName: "categorise",
          schema: categoriseSchema,
          prompt: "Categorise transaction",
        }),
      ).rejects.toThrow(LlmRefusalError);

      try {
        await adapter.generateStructured({
          schemaName: "categorise",
          schema: categoriseSchema,
          prompt: "Categorise transaction",
        });
        expect.unreachable("should have thrown LlmRefusalError");
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(LlmRefusalError);
        const refusalError = error as LlmRefusalError;
        expect(refusalError.message.length).toBeGreaterThan(0);
        expect(refusalError.refusalReason).toBe(refusalError.message);
      }
    });

    it("throws LlmMalformedJsonError for mock-malformed-json", async () => {
      const adapter = factory({ model: "mock-malformed-json" });

      await expect(
        adapter.generateStructured({
          schemaName: "categorise",
          schema: categoriseSchema,
          prompt: "Categorise transaction",
        }),
      ).rejects.toThrow(LlmMalformedJsonError);
    });

    it("throws LlmTimeoutError for mock-timeout when timeout is reached", async () => {
      const adapter = factory({ model: "mock-timeout", timeoutMs: 50 });

      await expect(
        adapter.generateStructured({
          schemaName: "categorise",
          schema: categoriseSchema,
          prompt: "Categorise transaction",
        }),
      ).rejects.toThrow(LlmTimeoutError);
    });

    it("throws when caller-initiated prompt.signal is aborted", async () => {
      const adapter = factory({ model: "mock-timeout" });
      const controller = new AbortController();

      const promise = adapter.generateStructured({
        schemaName: "categorise",
        schema: categoriseSchema,
        prompt: "Categorise transaction",
        signal: controller.signal,
      });

      controller.abort(new Error("Caller cancelled"));

      await expect(promise).rejects.toThrow();
    });

    it("throws LlmValidationError when response fails Zod schema", async () => {
      const adapter = factory({ model: "mock-ok" });

      try {
        await adapter.generateStructured({
          schemaName: "categorise",
          schema: invalidSchema,
          prompt: "Categorise transaction",
        });
        expect.unreachable("should have thrown LlmValidationError");
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(LlmValidationError);
        const validationError = error as LlmValidationError;
        expect(validationError.issues.length).toBeGreaterThan(0);
      }
    });
  });

  describe("OpenAiAdapter fallback mode", () => {
    it("handles strictJsonSchema: false by appending schema instructions", async () => {
      const adapter = new OpenAiAdapter({
        baseUrl: server.url,
        model: "mock-ok",
        strictJsonSchema: false,
      });

      const response = await adapter.generateStructured({
        schemaName: "categorise",
        schema: categoriseSchema,
        prompt: "Categorise Woolworths transaction",
      });

      expect(response.data.suggestions).toHaveLength(1);
      expect(response.data.suggestions[0]?.payee_name).toBe("Woolworths");
    });
  });

  describe("strict-mode schema normalization (story 14.11)", () => {
    /** Records each POST body and answers with `content` as the model's JSON reply. */
    function recordingFetch(content: unknown): {
      readonly bodies: Record<string, unknown>[];
      readonly fetchFn: typeof globalThis.fetch;
    } {
      const bodies: Record<string, unknown>[] = [];
      const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: JSON.stringify(content), refusal: null },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof globalThis.fetch;
      return { bodies, fetchFn };
    }

    /** Every object node of a strict wire schema, wherever `items`/nesting carries it. */
    function objectNodes(node: unknown, found: Record<string, unknown>[] = []) {
      if (Array.isArray(node)) {
        for (const item of node) objectNodes(item, found);
      } else if (typeof node === "object" && node !== null) {
        const rec = node as Record<string, unknown>;
        for (const value of Object.values(rec)) objectNodes(value, found);
        if (typeof rec.properties === "object" && rec.properties !== null) found.push(rec);
      }
      return found;
    }

    const strictRowInterpretPrompt = {
      schemaName: "row_interpret",
      schemaDescription: "Set-aside transaction row interpretation proposals",
      schema: rowInterpretOutputSchema,
      prompt:
        "Interpret the following raw statement rows into structured transaction proposals: [0] …",
    };

    it("lists every property in `required` with null unions on optionals for row_interpret", async () => {
      const { bodies, fetchFn } = recordingFetch({ proposals: [] });
      const adapter = new OpenAiAdapter({
        baseUrl: server.url,
        model: "strict-probe",
        fetch: fetchFn,
      });

      await adapter.generateStructured(strictRowInterpretPrompt);

      const responseFormat = bodies[0]?.response_format as Record<string, unknown>;
      expect(responseFormat.type).toBe("json_schema");
      const wireSchema = (responseFormat.json_schema as Record<string, unknown>).schema as Record<
        string,
        unknown
      >;
      // The defect: the all-optional proposal object reached the wire with no `required`
      // at all, and the strict endpoint answered 400 `invalid_response_format`.
      const asRecord = (value: unknown): Record<string, unknown> =>
        value as Record<string, unknown>;
      const items = asRecord(
        asRecord(asRecord(asRecord(wireSchema.properties).proposals).items).properties,
      ) as Record<string, Record<string, unknown>>;
      expect(Object.keys(items)).toEqual([
        "index",
        "rowId",
        "kind",
        "postedOn",
        "amountCents",
        "description",
        "ratePercent",
        "effectiveFrom",
        "confidence",
        "explanation",
      ]);
      expect(items.index).toEqual({
        type: ["integer", "null"],
        minimum: 0,
        maximum: 9007199254740991,
      });
      expect(items.postedOn?.type).toEqual(["string", "null"]);
      // An enum that becomes null-accepting carries the null in `enum` too, or a
      // spec-compliant strict validator still rejects a null answer.
      expect(items.kind).toEqual({
        type: ["string", "null"],
        enum: ["transaction", "rate_change", null],
      });
      expect(items.explanation).toEqual({ type: ["string", "null"] });
      // A null union that is already there is kept, not doubled; constraints stay put.
      expect(items.confidence).toEqual({
        anyOf: [{ type: "number", minimum: 0, maximum: 1 }, { type: "null" }],
      });
      for (const node of objectNodes(wireSchema)) {
        expect((node.required as string[]).slice().sort()).toEqual(
          Object.keys(node.properties as Record<string, unknown>).sort(),
        );
        expect(node.additionalProperties).toBe(false);
      }
    });

    it("reads an answer echoing nulls for optionals as the omitted-keys answer", async () => {
      const omitted = {
        proposals: [
          {
            index: 0,
            postedOn: "2026-11-02",
            amountCents: -4250,
            description: "Corners Corner St",
          },
        ],
      };
      const nulled = {
        proposals: [
          {
            index: 0,
            rowId: null,
            kind: null,
            postedOn: "2026-11-02",
            amountCents: -4250,
            description: "Corners Corner St",
            ratePercent: null,
            effectiveFrom: null,
            confidence: null,
            explanation: null,
          },
        ],
      };
      const answer = async (content: unknown) => {
        const { fetchFn } = recordingFetch(content);
        const adapter = new OpenAiAdapter({
          baseUrl: server.url,
          model: "strict-probe",
          fetch: fetchFn,
        });
        const response = await adapter.generateStructured(strictRowInterpretPrompt);
        return response.data;
      };

      expect(await answer(nulled)).toEqual(await answer(omitted));
    });

    it("still throws LlmValidationError when a required field is null", async () => {
      const { fetchFn } = recordingFetch({ proposals: null });
      const adapter = new OpenAiAdapter({
        baseUrl: server.url,
        model: "strict-probe",
        fetch: fetchFn,
      });

      await expect(adapter.generateStructured(strictRowInterpretPrompt)).rejects.toThrow(
        LlmValidationError,
      );
    });

    it("keeps an all-required schema like ping's byte-identical", async () => {
      const pingSchema = z.object({ ok: z.boolean() });
      const { bodies, fetchFn } = recordingFetch({ ok: true });
      const adapter = new OpenAiAdapter({
        baseUrl: server.url,
        model: "ping-probe",
        fetch: fetchFn,
      });

      await adapter.generateStructured({
        schemaName: "ping",
        schemaDescription: "Connectivity test ping",
        schema: pingSchema,
        prompt: 'Respond with JSON matching schema: {"ok": true}',
      });

      const responseFormat = bodies[0]?.response_format as Record<string, unknown>;
      const wireSchema = (responseFormat.json_schema as Record<string, unknown>).schema;
      expect(JSON.stringify(wireSchema)).toBe(JSON.stringify(zodToJsonSchema(pingSchema)));
    });

    it("leaves the non-strict body byte-identical", async () => {
      const { bodies, fetchFn } = recordingFetch({ proposals: [] });
      const adapter = new OpenAiAdapter({
        baseUrl: server.url,
        model: "non-strict",
        strictJsonSchema: false,
        fetch: fetchFn,
      });

      await adapter.generateStructured(strictRowInterpretPrompt);

      const body = bodies[0] as Record<string, unknown>;
      expect(body.response_format).toEqual({ type: "json_object" });
      const messages = body.messages as Array<{ role: string; content: string }>;
      const userContent = messages[messages.length - 1]?.content ?? "";
      expect(userContent).toContain(
        JSON.stringify(zodToJsonSchema(rowInterpretOutputSchema), null, 2),
      );
    });

    it("leaves the Anthropic tool body byte-identical", async () => {
      const bodies: Record<string, unknown>[] = [];
      const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            content: [{ type: "tool_use", name: "row_interpret", input: { proposals: [] } }],
            usage: { input_tokens: 10, output_tokens: 5 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof globalThis.fetch;
      const adapter = new AnthropicAdapter({
        baseUrl: server.url,
        model: "claude-probe",
        fetch: fetchFn,
      });

      await adapter.generateStructured(strictRowInterpretPrompt);

      const tools = bodies[0]?.tools as Array<Record<string, unknown>>;
      expect(JSON.stringify(tools[0]?.input_schema)).toBe(
        JSON.stringify(zodToJsonSchema(rowInterpretOutputSchema)),
      );
    });
  });
});
