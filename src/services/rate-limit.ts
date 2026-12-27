import { query } from "@/db";
import { RateLimitError } from "@/lib/errors";

const DEFAULT_CHAT_LIMIT_PER_WINDOW = 20;
const DEFAULT_WINDOW_SECONDS = 60;

export async function enforceChatRateLimit(
  userId: string,
  maxRequests = DEFAULT_CHAT_LIMIT_PER_WINDOW,
  windowSeconds = DEFAULT_WINDOW_SECONDS
): Promise<void> {
  const res = await query<{ request_count: number; retry_after: number }>(
    `
    INSERT INTO chat_rate_limits (user_id, window_start, request_count)
    VALUES ($1, now(), 1)
    ON CONFLICT (user_id) DO UPDATE SET
      request_count = CASE
        WHEN chat_rate_limits.window_start + ($2 * interval '1 second') <= now() THEN 1
        ELSE chat_rate_limits.request_count + 1
      END,
      window_start = CASE
        WHEN chat_rate_limits.window_start + ($2 * interval '1 second') <= now() THEN now()
        ELSE chat_rate_limits.window_start
      END
    RETURNING
      request_count,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_start + ($2 * interval '1 second') - now())))::int) AS retry_after
    `,
    [userId, windowSeconds]
  );

  const row = res.rows[0];
  if (row && row.request_count > maxRequests) {
    throw new RateLimitError(
      `Too many chat requests. Please wait ${row.retry_after}s and try again.`,
      row.retry_after
    );
  }
}
