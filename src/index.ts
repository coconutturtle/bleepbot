export interface Env {
  DB: D1Database;
  SECRET_KEY?: string;
  BOT_TOKEN?: string;
  CHAT_ID?: string;
  GOOGLE_SCRIPT_URL?: string;
}

const TIMEZONE = "Europe/London";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" && request.method === "GET") {
      return new Response("Hybrid Bleep Logger Active", { status: 200 });
    }

    if (url.pathname === "/log") {
      const key = url.searchParams.get("key");
      if (!env.SECRET_KEY || key !== env.SECRET_KEY) {
        return new Response("Unauthorized", { status: 401 });
      }

      const rawRole = url.searchParams.get("role") || "Unspecified Role";
      const role = decodeURIComponent(rawRole).trim().slice(0, 40);
      const rawSource = url.searchParams.get("source") || "Unspecified";
      const source = decodeURIComponent(rawSource).trim().slice(0, 40);

      const now = new Date();
      const timeString = new Intl.DateTimeFormat("en-GB", {
        timeZone: TIMEZONE,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(now);
      const dateString = new Intl.DateTimeFormat("en-CA", {
        timeZone: TIMEZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now);

      const lastBleep = await env.DB.prepare(
        "SELECT shift_count FROM shortcut_bleeps WHERE LOWER(role) = LOWER(?) AND created_at >= datetime('now', '-8 hours') ORDER BY id DESC LIMIT 1"
      ).bind(role).first<{ shift_count: number }>();

      const shiftCount = lastBleep ? lastBleep.shift_count + 1 : 1;

      await env.DB.prepare(
        "INSERT INTO shortcut_bleeps (role, source, shift_count) VALUES (?, ?, ?)"
      ).bind(role, source, shiftCount).run();

      const backgroundTasks: Promise<unknown>[] = [];

      if (env.BOT_TOKEN && env.CHAT_ID) {
        backgroundTasks.push(
          fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: env.CHAT_ID,
              text: `📟 *Bleep Logged* (#${shiftCount} this shift)\n• *Time:* ${timeString}\n• *Role:* ${role}\n• *From:* ${source}`,
              parse_mode: "Markdown",
            }),
          })
        );
      }

      if (env.GOOGLE_SCRIPT_URL) {
        backgroundTasks.push(
          fetch(env.GOOGLE_SCRIPT_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              key: env.SECRET_KEY,
              date: dateString,
              time: timeString,
              role,
              source,
              count: shiftCount,
              iso: now.toISOString(),
            }),
          })
        );
      }

      if (backgroundTasks.length > 0) {
        ctx.waitUntil(Promise.allSettled(backgroundTasks));
      }

      return new Response(`Logged ${source} (${role}: #${shiftCount} this shift)`, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    return new Response("Not Found", { status: 404 });
  },
};
