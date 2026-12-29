import { type Access, Discord } from "./discord";
import { DiscordDenied } from "./discord-data";
import { type DiscordEnv, enabled, linked } from "./discord-link";

export class DiscordScope {
  constructor(
    private env: DiscordEnv,
    private session: string,
    private viewer: string,
    private signal: AbortSignal,
  ) {}
  async check(extra?: string): Promise<Access> {
    this.signal.throwIfAborted();
    const { DB } = this.env;
    const scope = await DB.prepare(
      "SELECT owner,discordScope FROM sessions WHERE id=? AND deleted IS NULL",
    )
      .bind(this.session)
      .first<{ owner: string; discordScope: string }>();
    if (!scope?.discordScope || !enabled(this.env)) throw new DiscordDenied();
    const viewer = await linked(DB, this.viewer);
    if (!viewer) throw new DiscordDenied();
    const owner = scope.owner === this.viewer ? viewer : await linked(DB, scope.owner);
    if (owner?.version !== scope.discordScope) throw new DiscordDenied();
    const preview = this.env.PREVIEW === "true";
    const access = {
      reader: viewer.member,
      channel: preview ? undefined : this.env.DISCORD_RESEARCH_CHANNEL,
      preview,
      token: preview ? undefined : this.env.DISCORD_TOKEN,
    };
    const rows = await DB.prepare("SELECT channel FROM discord_sources WHERE session=?")
      .bind(this.session)
      .all<{ channel: string }>();
    const discord = new Discord(access, this.signal);
    await discord.list();
    for (const row of rows.results) await discord.resolve(row.channel);
    if (extra) await discord.resolve(extra);
    if (
      (await linked(DB, this.viewer))?.version !== viewer.version ||
      (scope.owner !== this.viewer &&
        (await linked(DB, scope.owner))?.version !== scope.discordScope)
    )
      throw new DiscordDenied();
    return access;
  }
  async readAccess(): Promise<Access> {
    const access = await this.check();
    return {
      ...access,
      beforeRead: async (room) => {
        await this.check(room);
        await this.env.DB.prepare(
          "INSERT OR IGNORE INTO discord_sources(session,channel) VALUES(?,?)",
        )
          .bind(this.session, room)
          .run();
      },
    };
  }
  async allowed() {
    try {
      await this.check();
      return true;
    } catch {
      await this.env.DB.prepare(`UPDATE jobs SET issue=json_set(issue,'$.state','cancelled')
        WHERE seq=(SELECT max(seq) FROM jobs WHERE session=?)
        AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND owner=? AND discordScope IS NOT NULL)
        AND json_extract(issue,'$.state') IN ('draft','ready','duplicate')`)
        .bind(this.session, this.session, this.viewer)
        .run();
      return false;
    }
  }
}
