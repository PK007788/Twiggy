import { APICallError } from "ai";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  formatGenieErrorMessage,
  isExplicitYes,
  trimMessagesForPrompt,
} from "@/services/genie";
import { resolveMcpUrl } from "@/services/genie-token";

describe("genie confirmation & safety helpers", () => {
  it("matches only strict explicit confirmations", () => {
    expect(isExplicitYes("yes")).toBe(true);
    expect(isExplicitYes("Yes!")).toBe(true);
    expect(isExplicitYes("confirm order.")).toBe(true);
    expect(isExplicitYes("go ahead")).toBe(true);

    expect(isExplicitYes("yes make it two")).toBe(false);
    expect(isExplicitYes("yes, swap for something less spicy")).toBe(false);
    expect(isExplicitYes("no")).toBe(false);
    expect(isExplicitYes("something nice")).toBe(false);
  });

  it("trims chat history and compacts older tool outputs", () => {
    const msgs = Array.from({ length: 12 }, (_, idx) => ({
      id: `m-${idx}`,
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      parts:
        idx % 2 === 0
          ? [{ type: "text" as const, text: `msg ${idx}` }]
          : [
              {
                type: "tool-search_restaurants" as const,
                toolCallId: `tc-${idx}`,
                state: "output-available" as const,
                input: { query: "dosa" },
                output: { big: "x".repeat(500) },
              },
              { type: "text" as const, text: `reply ${idx}` },
            ],
    }));

    const trimmed = trimMessagesForPrompt(msgs as never, 8);
    expect(trimmed).toHaveLength(8);
    const oldAssistant = trimmed[1];
    const toolPart = oldAssistant.parts[0] as unknown as {
      output: { summary?: string };
    };
    expect(toolPart.output.summary).toBe(
      "previous_tool_call_omitted_to_save_tokens"
    );
  });

  it("formats Groq rate limit errors clearly", () => {
    const rateErr = new APICallError({
      message: "Rate limit reached",
      url: "https://api.groq.com/openai/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 429,
      responseHeaders: {},
      isRetryable: true,
    });
    expect(formatGenieErrorMessage(rateErr)).toMatch(/Groq rate limit reached/i);
    expect(
      formatGenieErrorMessage(new Error("429 Too Many Requests: tokens per minute"))
    ).toMatch(/Groq rate limit reached/i);
  });

  it("resolves /mcp URL only from trusted MCP_URL, Vercel env, or localhost", () => {
    const origMcpUrl = process.env.MCP_URL;
    const origVercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    const origVercelUrl = process.env.VERCEL_URL;
    delete process.env.MCP_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL_URL;
    try {
      const localReq = new NextRequest("http://localhost:3000/api/chat");
      expect(resolveMcpUrl(localReq).toString()).toBe("http://localhost:3000/mcp");

      process.env.VERCEL_URL = "twiggy-seven-ruddy.vercel.app";
      const spoofReq = new NextRequest("https://evil.attacker.com/api/chat", {
        headers: {
          "x-forwarded-host": "evil.attacker.com",
          "x-forwarded-proto": "https",
        },
      });
      expect(resolveMcpUrl(spoofReq).toString()).toBe(
        "https://twiggy-seven-ruddy.vercel.app/mcp"
      );

      delete process.env.VERCEL_URL;
      expect(() => resolveMcpUrl(spoofReq)).toThrow(/MCP_URL/);

      process.env.MCP_URL = "https://custom.example.com/mcp";
      expect(resolveMcpUrl(spoofReq).toString()).toBe(
        "https://custom.example.com/mcp"
      );
    } finally {
      if (origMcpUrl !== undefined) process.env.MCP_URL = origMcpUrl;
      else delete process.env.MCP_URL;
      if (origVercelProd !== undefined)
        process.env.VERCEL_PROJECT_PRODUCTION_URL = origVercelProd;
      else delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
      if (origVercelUrl !== undefined) process.env.VERCEL_URL = origVercelUrl;
      else delete process.env.VERCEL_URL;
    }
  });

  it("never leaks raw SQL or stack traces in formatted errors", () => {
    const msg = formatGenieErrorMessage(
      new Error("SELECT * FROM users WHERE password_hash = $1 failed at line 42")
    );
    expect(msg).not.toContain("SELECT");
    expect(msg).not.toContain("password_hash");
  });
});
