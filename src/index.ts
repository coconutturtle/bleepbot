import { Bot, InlineKeyboard, Keyboard, InputFile, webhookCallback } from "grammy";

export interface Env {
  BOT_TOKEN: string;
  DB: D1Database;
}

interface BleepRow {
  id: number;
  extension: string;
  source: string | null;
  repeat_count: number;
  status: string;
  created_at: string;
  closed_at: string | null;
}

const SOURCES = [
  "Referral ED",
  "Ward Nurse",
  "ED Nurse",
  "Walk-in Centre Referral",
  "GP Referral",
];

const NO_EXT_BTN = "📟 No Extension / Unknown";

const mainMenu = new Keyboard()
  .text(NO_EXT_BTN)
  .resized()
  .persistent();

function buildSourceKeyboard(bleepId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text(SOURCES[0], `src:${bleepId}:0`).text(SOURCES[2], `src:${bleepId}:2`).row()
    .text(SOURCES[1], `src:${bleepId}:1`).text(SOURCES[3], `src:${bleepId}:3`).row()
    .text(SOURCES[4], `src:${bleepId}:4`).text("↩️ Undo", `undo_cb:${bleepId}`);
}

async function renderQueue(
  bot: Bot,
  env: Env,
  chatId: number,
  repost: boolean
): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id, extension, repeat_count, created_at FROM bleeps WHERE chat_id = ? AND status = 'open' ORDER BY id ASC"
  ).bind(chatId).all<BleepRow>();

  const state = await env.DB.prepare(
    "SELECT queue_message_id, last_repeat_bleep_id FROM chat_state WHERE chat_id = ?"
  ).bind(chatId).first<{ queue_message_id: number | null; last_repeat_bleep_id: number | null }>();

  let text = "📟 *Pending Bleeps*\n";
  const kb = new InlineKeyboard();

  if (!results.length) {
    text += "_No pending bleeps._";
  } else {
    text += "_Tap 📞 when called back, 🔁 for repeat bleep, 🗑️ to remove._";
    for (const b of results) {
      const time = b.created_at ? b.created_at.slice(11, 16) : "";
      const repLabel = b.repeat_count > 1 ? `🔁 x${b.repeat_count}` : "🔁 +1";
      kb.text(`📞 ${b.extension} (${time})`, `cb:${b.id}`)
        .text(repLabel, `rep:${b.id}`)
        .text("🗑️", `del:${b.id}`)
        .row();
    }
  }

  if (state?.last_repeat_bleep_id) {
    const repBleep = results.find((r) => r.id === state.last_repeat_bleep_id);
    if (repBleep && repBleep.repeat_count > 1) {
      kb.text(`↩️ Undo repeat (${repBleep.extension})`, `undo_rep:${repBleep.id}`).row();
    }
  }

  if (!repost && state?.queue_message_id) {
    try {
      await bot.api.editMessageText(chatId, state.queue_message_id, text, {
        parse_mode: "Markdown",
        reply_markup: kb,
      });
      return;
    } catch {
      // Fallback to reposting if message can't be edited
    }
  }

  if (state?.queue_message_id) {
    try {
      await bot.api.deleteMessage(chatId, state.queue_message_id);
    } catch {
      // Ignore if already deleted
    }
  }

  const sent = await bot.api.sendMessage(chatId, text, {
    parse_mode: "Markdown",
    reply_markup: kb,
  });

  await env.DB.prepare(
    "INSERT INTO chat_state (chat_id, queue_message_id) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET queue_message_id = excluded.queue_message_id"
  ).bind(chatId, sent.message_id).run();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Bleep Bot Active", { status: 200 });
    }

    const bot = new Bot(env.BOT_TOKEN);

    bot.command("start", async (ctx) => {
      await ctx.reply(
        "📟 *T&O Bleep Logger Active*\n\n" +
        "• Type an extension (e.g. `4123`) to log immediately\n" +
        "• Or tap *No Extension / Unknown*\n" +
        "• Use /queue to refresh pending bleeps\n" +
        "• Use /export to download CSV\n\n" +
        "⚠️ *IG Rule: Never enter patient-identifiable data (PID).*",
        { parse_mode: "Markdown", reply_markup: mainMenu }
      );
      await renderQueue(bot, env, ctx.chat.id, true);
    });

    bot.command("queue", async (ctx) => {
      await renderQueue(bot, env, ctx.chat.id, true);
    });

    bot.command("export", async (ctx) => {
      const { results } = await env.DB.prepare(
        "SELECT id, extension, source, repeat_count, status, created_at, closed_at FROM bleeps WHERE chat_id = ? AND status != 'deleted' ORDER BY id DESC LIMIT 2000"
      ).bind(ctx.chat.id).all<BleepRow>();

      const header = "id,extension,source,repeat_count,status,created_at,closed_at\n";
      const rows = results.map(
        (r) =>
          `${r.id},"${r.extension}","${r.source || ""}",${r.repeat_count},${r.status},${r.created_at},${r.closed_at || ""}`
      ).join("\n");

      const csvBytes = new TextEncoder().encode(header + rows);
      await ctx.replyWithDocument(new InputFile(csvBytes, "bleep_log.csv"));
    });

    bot.callbackQuery(/^cb:(\d+)$/, async (ctx) => {
      const id = Number(ctx.match[1]);
      const chatId = ctx.chat!.id;

      await Promise.all([
        ctx.answerCallbackQuery("Marked called back"),
        env.DB.prepare(
          "UPDATE bleeps SET status = 'closed', closed_at = CURRENT_TIMESTAMP WHERE id = ?"
        ).bind(id).run(),
      ]);

      const bleep = await env.DB.prepare("SELECT extension FROM bleeps WHERE id = ?")
        .bind(id).first<{ extension: string }>();

      await renderQueue(bot, env, chatId, false);
      await ctx.reply(`📞 *Who was ${bleep?.extension || "this bleep"}?*`, {
        parse_mode: "Markdown",
        reply_markup: buildSourceKeyboard(id),
      });
    });

    bot.callbackQuery(/^src:(\d+):(\d+)$/, async (ctx) => {
      const id = Number(ctx.match[1]);
      const source = SOURCES[Number(ctx.match[2])] || "Other";

      await Promise.all([
        ctx.answerCallbackQuery(`Saved: ${source}`),
        env.DB.prepare("UPDATE bleeps SET source = ? WHERE id = ?").bind(source, id).run(),
      ]);

      const bleep = await env.DB.prepare("SELECT extension, repeat_count FROM bleeps WHERE id = ?")
        .bind(id).first<{ extension: string; repeat_count: number }>();

      const repText = bleep && bleep.repeat_count > 1 ? ` (x${bleep.repeat_count})` : "";
      const undoKb = new InlineKeyboard().text("↩️ Undo", `undo_cb:${id}`);

      await ctx.editMessageText(
        `✅ *${bleep?.extension || "Bleep"}*${repText} — ${source}`,
        { parse_mode: "Markdown", reply_markup: undoKb }
      );
    });

    bot.callbackQuery(/^undo_cb:(\d+)$/, async (ctx) => {
      const id = Number(ctx.match[1]);
      const chatId = ctx.chat!.id;

      await Promise.all([
        ctx.answerCallbackQuery("Restored to pending queue"),
        env.DB.prepare(
          "UPDATE bleeps SET status = 'open', closed_at = NULL, source = NULL WHERE id = ?"
        ).bind(id).run(),
      ]);

      try {
        await ctx.deleteMessage();
      } catch {
        // Ignore
      }
      await renderQueue(bot, env, chatId, false);
    });

    bot.callbackQuery(/^rep:(\d+)$/, async (ctx) => {
      const id = Number(ctx.match[1]);
      const chatId = ctx.chat!.id;

      await Promise.all([
        ctx.answerCallbackQuery("Repeat bleep logged 🔁"),
        env.DB.prepare("UPDATE bleeps SET repeat_count = repeat_count + 1 WHERE id = ?").bind(id).run(),
        env.DB.prepare("INSERT INTO bleep_events (bleep_id, event_type) VALUES (?, 'repeat')").bind(id).run(),
        env.DB.prepare(
          "INSERT INTO chat_state (chat_id, last_repeat_bleep_id) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET last_repeat_bleep_id = excluded.last_repeat_bleep_id"
        ).bind(chatId, id).run(),
      ]);

      await renderQueue(bot, env, chatId, false);
    });

    bot.callbackQuery(/^undo_rep:(\d+)$/, async (ctx) => {
      const id = Number(ctx.match[1]);
      const chatId = ctx.chat!.id;

      await Promise.all([
        ctx.answerCallbackQuery("Repeat undone"),
        env.DB.prepare(
          "UPDATE bleeps SET repeat_count = MAX(1, repeat_count - 1) WHERE id = ?"
        ).bind(id).run(),
        env.DB.prepare(
          "DELETE FROM bleep_events WHERE id = (SELECT id FROM bleep_events WHERE bleep_id = ? AND event_type = 'repeat' ORDER BY id DESC LIMIT 1)"
        ).bind(id).run(),
        env.DB.prepare(
          "UPDATE chat_state SET last_repeat_bleep_id = NULL WHERE chat_id = ?"
        ).bind(chatId).run(),
      ]);

      await renderQueue(bot, env, chatId, false);
    });

    bot.callbackQuery(/^del:(\d+)$/, async (ctx) => {
      const id = Number(ctx.match[1]);
      const chatId = ctx.chat!.id;

      await Promise.all([
        ctx.answerCallbackQuery("Removed"),
        env.DB.prepare("UPDATE bleeps SET status = 'deleted' WHERE id = ?").bind(id).run(),
      ]);

      const bleep = await env.DB.prepare("SELECT extension FROM bleeps WHERE id = ?")
        .bind(id).first<{ extension: string }>();

      await renderQueue(bot, env, chatId, false);
      await ctx.reply(`🗑️ Removed *${bleep?.extension || "bleep"}*`, {
        parse_mode: "Markdown",
        reply_markup: new InlineKeyboard().text("↩️ Undo", `undo_del:${id}`),
      });
    });

    bot.callbackQuery(/^undo_del:(\d+)$/, async (ctx) => {
      const id = Number(ctx.match[1]);
      const chatId = ctx.chat!.id;

      await Promise.all([
        ctx.answerCallbackQuery("Restored"),
        env.DB.prepare("UPDATE bleeps SET status = 'open' WHERE id = ?").bind(id).run(),
      ]);

      try {
        await ctx.deleteMessage();
      } catch {
        // Ignore
      }
      await renderQueue(bot, env, chatId, false);
    });

    bot.on("message:text", async (ctx) => {
      const text = ctx.message.text.trim();
      if (text.startsWith("/")) return;

      const extension = text === NO_EXT_BTN ? "Unknown" : text.slice(0, 15);
      const chatId = ctx.chat.id;

      const res = await env.DB.prepare(
        "INSERT INTO bleeps (chat_id, extension) VALUES (?, ?) RETURNING id"
      ).bind(chatId, extension).first<{ id: number }>();

      if (res?.id) {
        await env.DB.prepare(
          "INSERT INTO bleep_events (bleep_id, event_type) VALUES (?, 'initial')"
        ).bind(res.id).run();
      }

      await env.DB.prepare(
        "UPDATE chat_state SET last_repeat_bleep_id = NULL WHERE chat_id = ?"
      ).bind(chatId).run();

      await renderQueue(bot, env, chatId, true);
    });

    return webhookCallback(bot, "cloudflare-mod")(request);
  },
};
