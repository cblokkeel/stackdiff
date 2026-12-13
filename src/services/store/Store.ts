import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-bun"
import { Array as Arr, Context, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { dirname, join } from "node:path"
import { ChatMessage } from "../../domain/chat"
import { Comment, Handed, LineRange, Reply, ReplyAuthor } from "../../domain/comments"
import { type ChunkId, CommentId, type CommitSha, type EventId, SessionId, ShipId } from "../../domain/ids"
import { PlanFact, PlanJson } from "../../domain/plan"
import { Approval, type Change, defaultDiffSettings, DiffSettings, Page, type ReviewFacts, type Send } from "../../domain/review"
import { type SessionEvent, SessionEventJson } from "../../domain/session"
import {
  BranchTemplate,
  ChunkAt,
  defaultShipSettings,
  graphiteLink,
  Pushed,
  ShipSettings,
  Shipped,
  type StackToolSetting,
  TitleTemplate
} from "../../domain/ship"
import { Git } from "../git/Git"

const migrations = SqliteMigrator.layer({
  loader: SqliteMigrator.fromRecord({
    "0001_marks_and_settings": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE marks (
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          chunk TEXT NOT NULL,
          hash TEXT NOT NULL,
          head TEXT NOT NULL,
          PRIMARY KEY (branch, base, chunk)
        )
      `
      yield* sql`CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)`
    }),
    "0002_comments_and_review_events": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE comments (
          id TEXT PRIMARY KEY,
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          chunk TEXT NOT NULL,
          path TEXT NOT NULL,
          side TEXT NOT NULL,
          first_line INTEGER NOT NULL,
          last_line INTEGER NOT NULL,
          commit_sha TEXT NOT NULL,
          lines TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `
      yield* sql`
        CREATE TABLE replies (
          id TEXT PRIMARY KEY,
          comment TEXT NOT NULL REFERENCES comments (id),
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `
      yield* sql`CREATE TABLE resolutions (comment TEXT PRIMARY KEY REFERENCES comments (id))`
      yield* sql`CREATE TABLE outdated (comment TEXT PRIMARY KEY REFERENCES comments (id), head TEXT NOT NULL)`
      yield* sql`
        CREATE TABLE review_events (
          id TEXT PRIMARY KEY,
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          kind TEXT NOT NULL,
          head TEXT NOT NULL,
          approved TEXT,
          summary TEXT
        )
      `
      yield* sql`
        CREATE TABLE sent (
          comment TEXT PRIMARY KEY REFERENCES comments (id),
          send TEXT NOT NULL REFERENCES review_events (id)
        )
      `
    }),
    "0003_review_events_cover_content": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE review_events ADD COLUMN content TEXT NOT NULL DEFAULT ''`
      yield* sql`UPDATE review_events SET head = approved WHERE kind = 'Approval'`
      yield* sql`ALTER TABLE review_events DROP COLUMN approved`
    }),
    "0004_plans": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE plans (
          id TEXT PRIMARY KEY,
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          head TEXT NOT NULL,
          base_sha TEXT NOT NULL,
          plan TEXT NOT NULL
        )
      `
    }),
    "0005_sessions": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE replies ADD COLUMN author TEXT NOT NULL DEFAULT '{"_tag":"You"}'`
      yield* sql`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          agent TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `
      yield* sql`
        CREATE TABLE session_events (
          id TEXT PRIMARY KEY,
          session TEXT NOT NULL REFERENCES sessions (id),
          event TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `
      yield* sql`CREATE TABLE delivered (event TEXT PRIMARY KEY REFERENCES session_events (id))`
      yield* sql`
        CREATE TABLE handed (
          comment TEXT NOT NULL REFERENCES comments (id),
          via TEXT NOT NULL,
          after INTEGER NOT NULL,
          PRIMARY KEY (comment, via)
        )
      `
      yield* sql`
        INSERT INTO handed (comment, via, after)
        SELECT sent.comment, sent.send, (SELECT count(*) FROM replies WHERE replies.comment = sent.comment)
        FROM sent ORDER BY sent.rowid
      `
      yield* sql`DROP TABLE sent`
    }),
    "0006_prs": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE prs (
          id TEXT PRIMARY KEY,
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          number INTEGER NOT NULL,
          url TEXT NOT NULL,
          head TEXT NOT NULL,
          cover TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `
      yield* sql`
        CREATE TABLE pr_pushes (
          id TEXT PRIMARY KEY,
          pr TEXT NOT NULL REFERENCES prs (id),
          commit_sha TEXT NOT NULL,
          onto TEXT NOT NULL,
          on_commit TEXT NOT NULL,
          hashes TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `
    }),
    "0007_pr_pushes_built": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE pr_pushes ADD COLUMN built TEXT NOT NULL DEFAULT ''`
      yield* sql`UPDATE pr_pushes SET built = commit_sha`
    }),
    "0008_visits": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE visits (
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          page TEXT NOT NULL,
          PRIMARY KEY (branch, base)
        )
      `
    }),
    "0009_chat": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE chat_messages (
          id TEXT PRIMARY KEY,
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          message TEXT NOT NULL
        )
      `
    }),
    "0010_prs_one_chunk": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE prs ADD COLUMN chunk TEXT NOT NULL DEFAULT ''`
      yield* sql`
        UPDATE prs SET chunk = json_extract(cover, '$.ids[0]')
        WHERE json_extract(cover, '$._tag') = 'Chunks' AND json_array_length(cover, '$.ids') = 1
      `
      yield* sql`DELETE FROM pr_pushes WHERE pr IN (SELECT id FROM prs WHERE chunk = '')`
      yield* sql`DELETE FROM prs WHERE chunk = ''`
      yield* sql`ALTER TABLE prs DROP COLUMN cover`
    }),
    "0011_ship_settings": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        INSERT INTO settings (name, value)
        SELECT 'ship', json_object(
          'tool', CASE json_extract(value, '$') WHEN 'detect' THEN 'auto' ELSE json_extract(value, '$') END,
          'branchTemplate', '{branch}-{chunk}'
        )
        FROM settings WHERE name = 'stack-tool'
      `
      yield* sql`DELETE FROM settings WHERE name = 'stack-tool'`
    }),
    "0012_fixes_span_snapshots": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE handed ADD COLUMN head TEXT NOT NULL DEFAULT ''`
      yield* sql`
        UPDATE replies SET author = json_set(author, '$.reply.since', json_extract(author, '$.reply.commit'))
        WHERE json_extract(author, '$.reply._tag') = 'Fix'
      `
    }),
    "0013_branch_template_per_review": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE ship_templates (
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          template TEXT NOT NULL,
          PRIMARY KEY (branch, base)
        )
      `
      yield* sql`
        UPDATE settings SET value = json_set(value, '$.branchTemplate', '{chunk}')
        WHERE name = 'ship' AND (
          json_extract(value, '$.branchTemplate') LIKE '%{branch}%'
          OR json_extract(value, '$.branchTemplate') LIKE '%{ticket}%'
          OR (json_extract(value, '$.branchTemplate') NOT LIKE '%{chunk}%' AND json_extract(value, '$.branchTemplate') NOT LIKE '%{n}%')
        )
      `
    }),
    "0014_review_moves": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        CREATE TABLE review_moves (
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          review_branch TEXT NOT NULL,
          review_base TEXT NOT NULL,
          PRIMARY KEY (branch, base)
        )
      `
    }),
    "0015_chat_quotes": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE chat_messages SET message = json_set(message, '$.quote', NULL) WHERE json_extract(message, '$._tag') = 'Asked'`
      yield* sql`UPDATE session_events SET event = json_set(event, '$.quote', NULL) WHERE json_extract(event, '$.type') = 'chat'`
    }),
    "0016_graphite_pr_links": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const openedWithGraphite = yield* sql<{ readonly id: string; readonly url: string }>`
        SELECT id, url FROM prs
        WHERE EXISTS (SELECT 1 FROM settings WHERE name = 'ship' AND json_extract(value, '$.tool') = 'graphite')
      `
      yield* Effect.forEach(openedWithGraphite, (pr) => sql`UPDATE prs SET url = ${graphiteLink(pr.url)} WHERE id = ${pr.id}`)
    }),
    "0017_deletions": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE deletions (comment TEXT PRIMARY KEY REFERENCES comments (id))`
    }),
    "0018_title_and_instructions": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`ALTER TABLE ship_templates ADD COLUMN title_template TEXT`
      yield* sql`ALTER TABLE ship_templates ADD COLUMN instructions TEXT`
    }),
    "0019_pr_descriptions": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE pr_descriptions (pr TEXT PRIMARY KEY REFERENCES prs (id), created_at INTEGER NOT NULL)`
    }),
    "0020_approved_becomes_closed": Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`
        UPDATE session_events SET event = json_remove(json_set(event, '$.type', 'closed'), '$.head')
        WHERE json_extract(event, '$.type') = 'approved'
      `
    })
  })
})

const ChangeRow = Schema.Struct({ branch: Schema.String, base: Schema.String })

const changeRow = (change: Change) => ({ branch: change.branch ?? "", base: change.base })

const DiffSettingsJson = Schema.fromJsonString(DiffSettings)

const PageJson = Schema.fromJsonString(Page)

const ShipSettingsJson = Schema.fromJsonString(ShipSettings)

const ChatMessageJson = Schema.fromJsonString(ChatMessage)

const CommentRow = Schema.Struct({
  ...Comment.fields,
  range: Schema.fromJsonString(LineRange),
  lines: Schema.fromJsonString(Comment.fields.lines)
})

const IdRow = Schema.Struct({ id: CommentId })

const ReplyAuthorJson = Schema.fromJsonString(ReplyAuthor)

const ReplyRow = Schema.Struct({ ...Reply.fields, author: ReplyAuthorJson })

const SessionRow = Schema.Struct({ id: SessionId, agent: Schema.String })

const LoggedRow = Schema.Struct({ event: SessionEventJson, delivered: Schema.BooleanFromBit })

interface Opened {
  readonly id: SessionId
  readonly agent: string
  readonly createdAt: number
}

export interface Telling {
  readonly event: SessionEvent
  readonly handed: ReadonlyArray<Handing>
  readonly createdAt: number
}

export interface Handing {
  readonly comment: CommentId
  readonly after: number
  readonly head: CommitSha
}

const PlanRow = Schema.Struct({ ...PlanFact.fields, plan: PlanJson })

const HashesJson = Schema.fromJsonString(Schema.Array(ChunkAt))

const PushedRow = Schema.Struct({ ...Pushed.fields, hashes: HashesJson })

export class Store extends Context.Service<Store, {
  readonly facts: (change: Change) => Effect.Effect<ReviewFacts>
  readonly approve: (change: Change, approval: Approval) => Effect.Effect<void>
  readonly unapprove: (change: Change, chunk: ChunkId) => Effect.Effect<void>
  readonly comment: (change: Change, comment: Comment) => Effect.Effect<void>
  readonly reply: (reply: Reply, answer: Telling | null) => Effect.Effect<void>
  readonly chatMessages: (change: Change) => Effect.Effect<ReadonlyArray<ChatMessage>>
  readonly chat: (change: Change, message: ChatMessage, telling: Telling | null) => Effect.Effect<void>
  readonly resolve: (comment: CommentId) => Effect.Effect<void>
  readonly unresolve: (comment: CommentId) => Effect.Effect<void>
  readonly deleteComment: (comment: CommentId) => Effect.Effect<void>
  readonly outdate: (comments: ReadonlyArray<CommentId>, head: CommitSha) => Effect.Effect<void>
  readonly send: (
    change: Change,
    send: Send,
    handed: ReadonlyArray<Handing>,
    telling: Telling | null
  ) => Effect.Effect<void>
  readonly openSession: (change: Change, session: Opened) => Effect.Effect<void>
  readonly tell: (telling: Telling) => Effect.Effect<void>
  readonly deliver: (events: ReadonlyArray<EventId>) => Effect.Effect<void>
  readonly plan: (change: Change) => Effect.Effect<Option.Option<PlanFact>>
  readonly savePlan: (change: Change, plan: PlanFact) => Effect.Effect<void>
  readonly diffSettings: Effect.Effect<DiffSettings>
  readonly setDiffSettings: (settings: DiffSettings) => Effect.Effect<void>
  readonly visit: (change: Change, page: Page) => Effect.Effect<void>
  readonly ship: (change: Change, shipped: Shipped, pushed: Pushed, at: number) => Effect.Effect<void>
  readonly pushed: (pushes: ReadonlyArray<Pushed>, at: number) => Effect.Effect<void>
  readonly stackTool: Effect.Effect<StackToolSetting>
  readonly setStackTool: (tool: StackToolSetting) => Effect.Effect<void>
  readonly shipSettings: (change: Change) => Effect.Effect<ShipSettings>
  readonly setShipSettings: (change: Change, settings: ShipSettings) => Effect.Effect<void>
  readonly describe: (pr: ShipId, at: number) => Effect.Effect<void>
  readonly follow: (from: Change, to: Change) => Effect.Effect<void>
}>()("stackdiff/services/Store") {
  private static readonly make = Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient

    const findApprovals = SqlSchema.findAll({
      Request: ChangeRow,
      Result: Approval,
      execute: ({ branch, base }) =>
        sql`SELECT chunk, hash, head FROM marks WHERE branch = ${branch} AND base = ${base} ORDER BY chunk`
    })

    const findComments = SqlSchema.findAll({
      Request: ChangeRow,
      Result: CommentRow,
      execute: ({ branch, base }) =>
        sql`
          SELECT id, chunk, path, json_object('side', side, 'start', first_line, 'end', last_line) AS range,
            commit_sha AS "commit", lines, body, created_at AS createdAt
          FROM comments WHERE branch = ${branch} AND base = ${base} AND id NOT IN (SELECT comment FROM deletions)
          ORDER BY rowid
        `
    })

    const findReplies = SqlSchema.findAll({
      Request: ChangeRow,
      Result: ReplyRow,
      execute: ({ branch, base }) =>
        sql`
          SELECT replies.id, replies.comment, replies.author, replies.body, replies.created_at AS createdAt
          FROM replies JOIN comments ON comments.id = replies.comment
          WHERE comments.branch = ${branch} AND comments.base = ${base} ORDER BY replies.rowid
        `
    })

    const findHanded = SqlSchema.findAll({
      Request: ChangeRow,
      Result: Handed,
      execute: ({ branch, base }) =>
        sql`
          SELECT handed.comment, handed.after, handed.head, session_events.created_at AS toAgentAt
          FROM handed JOIN comments ON comments.id = handed.comment
            LEFT JOIN session_events ON session_events.id = handed.via
          WHERE comments.branch = ${branch} AND comments.base = ${base} ORDER BY handed.rowid
        `
    })

    const findSession = SqlSchema.findOneOption({
      Request: ChangeRow,
      Result: SessionRow,
      execute: ({ branch, base }) =>
        sql`SELECT id, agent FROM sessions WHERE branch = ${branch} AND base = ${base} ORDER BY rowid DESC LIMIT 1`
    })

    const findLog = SqlSchema.findAll({
      Request: SessionId,
      Result: LoggedRow,
      execute: (session) =>
        sql`
          SELECT session_events.event, delivered.event IS NOT NULL AS delivered
          FROM session_events LEFT JOIN delivered ON delivered.event = session_events.id
          WHERE session_events.session = ${session} ORDER BY session_events.rowid
        `
    })

    const sessionOf = (change: typeof ChangeRow.Type) =>
      findSession(change).pipe(
        Effect.flatMap(Option.match({
          onNone: () => Effect.succeed(null),
          onSome: (session) => Effect.map(findLog(session.id), (log) => ({ ...session, log }))
        }))
      )

    const commentIdsIn = (table: "resolutions" | "outdated") =>
      SqlSchema.findAll({
        Request: ChangeRow,
        Result: IdRow,
        execute: ({ branch, base }) =>
          sql`
            SELECT ${sql(table)}.comment AS id
            FROM ${sql(table)} JOIN comments ON comments.id = ${sql(table)}.comment
            WHERE comments.branch = ${branch} AND comments.base = ${base} ORDER BY ${sql(table)}.rowid
          `
      })
    const ids = (table: "resolutions" | "outdated", change: typeof ChangeRow.Type) =>
      commentIdsIn(table)(change).pipe(Effect.map((rows) => rows.map((row) => row.id)))

    const findChat = SqlSchema.findAll({
      Request: ChangeRow,
      Result: Schema.Struct({ message: ChatMessageJson }),
      execute: ({ branch, base }) =>
        sql`SELECT message FROM chat_messages WHERE branch = ${branch} AND base = ${base} ORDER BY rowid`
    })

    const findPlan = SqlSchema.findOneOption({
      Request: ChangeRow,
      Result: PlanRow,
      execute: ({ branch, base }) =>
        sql`
          SELECT id, head, base_sha AS base, plan FROM plans
          WHERE branch = ${branch} AND base = ${base} ORDER BY rowid DESC LIMIT 1
        `
    })

    const findShipped = SqlSchema.findAll({
      Request: ChangeRow,
      Result: Shipped,
      execute: ({ branch, base }) =>
        sql`SELECT id, number, url, head, chunk FROM prs WHERE branch = ${branch} AND base = ${base} ORDER BY rowid`
    })

    const findDescribed = SqlSchema.findAll({
      Request: ChangeRow,
      Result: Schema.Struct({ pr: ShipId }),
      execute: ({ branch, base }) =>
        sql`
          SELECT pr_descriptions.pr FROM pr_descriptions JOIN prs ON prs.id = pr_descriptions.pr
          WHERE prs.branch = ${branch} AND prs.base = ${base} ORDER BY pr_descriptions.rowid
        `
    })

    const findVisit = SqlSchema.findOneOption({
      Request: ChangeRow,
      Result: Schema.Struct({ page: PageJson }),
      execute: ({ branch, base }) => sql`SELECT page FROM visits WHERE branch = ${branch} AND base = ${base}`
    })

    const findPushes = SqlSchema.findAll({
      Request: ChangeRow,
      Result: PushedRow,
      execute: ({ branch, base }) =>
        sql`
          SELECT pr_pushes.id, pr_pushes.pr, pr_pushes.commit_sha AS "commit", pr_pushes.onto, pr_pushes.on_commit AS "on",
            pr_pushes.hashes
          FROM pr_pushes JOIN prs ON prs.id = pr_pushes.pr
          WHERE prs.branch = ${branch} AND prs.base = ${base} ORDER BY pr_pushes.rowid
        `
    })

    const insertPush = Effect.fnUntraced(function*(pushed: Pushed, at: number) {
      yield* sql`
        INSERT INTO pr_pushes ${
        sql.insert({
          id: pushed.id,
          pr: pushed.pr,
          commit_sha: pushed.commit,
          onto: pushed.onto,
          on_commit: pushed.on,
          hashes: yield* Schema.encodeEffect(HashesJson)(pushed.hashes),
          created_at: at
        })
      }
        ON CONFLICT (id) DO NOTHING
      `
    })

    const findDiffSettings = SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: Schema.Struct({ value: DiffSettingsJson }),
      execute: () => sql`SELECT value FROM settings WHERE name = 'diff'`
    })

    const findShipSettings = SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: Schema.Struct({ value: ShipSettingsJson }),
      execute: () => sql`SELECT value FROM settings WHERE name = 'ship'`
    })

    const findMove = SqlSchema.findOneOption({
      Request: ChangeRow,
      Result: Schema.Struct({ branch: Schema.String, base: Schema.String }),
      execute: ({ branch, base }) =>
        sql`SELECT review_branch AS branch, review_base AS base FROM review_moves WHERE branch = ${branch} AND base = ${base}`
    })

    const keyOf = (change: Change) =>
      findMove(changeRow(change)).pipe(
        Effect.map(Option.getOrElse(() => changeRow(change))),
        Effect.orDie
      )

    const findTemplates = SqlSchema.findOneOption({
      Request: ChangeRow,
      Result: Schema.Struct({
        branchTemplate: BranchTemplate,
        titleTemplate: Schema.NullOr(TitleTemplate),
        instructions: Schema.NullOr(Schema.String)
      }),
      execute: ({ branch, base }) =>
        sql`
          SELECT template AS branchTemplate, title_template AS titleTemplate, instructions
          FROM ship_templates WHERE branch = ${branch} AND base = ${base}
        `
    })

    const repoShipSettings = findShipSettings(undefined).pipe(
      Effect.map(Option.match({ onNone: () => defaultShipSettings, onSome: (row) => row.value })),
      Effect.orDie
    )

    const saveShipSettings = (settings: ShipSettings) =>
      Schema.encodeEffect(ShipSettingsJson)(settings).pipe(Effect.flatMap((value) => saveSetting("ship", value)))

    const saveSetting = (name: string, value: string) =>
      sql`
        INSERT INTO settings ${sql.insert({ name, value })}
        ON CONFLICT (name) DO UPDATE SET value = excluded.value
      `.pipe(Effect.asVoid)

    const insertHanded = (via: string, handed: ReadonlyArray<Handing>) => {
      const rows = handed.map((handing) => ({ comment: handing.comment, via, after: handing.after, head: handing.head }))
      if (!Arr.isArrayNonEmpty(rows)) return Effect.void
      return sql`INSERT INTO handed ${sql.insert(rows)} ON CONFLICT (comment, via) DO NOTHING`.pipe(Effect.asVoid)
    }

    const insertTelling = Effect.fnUntraced(function*(telling: Telling) {
      const { event } = telling
      const inserted = yield* sql`
        INSERT INTO session_events ${
        sql.insert({
          id: event.id,
          session: event.session,
          event: yield* Schema.encodeEffect(SessionEventJson)(event),
          created_at: telling.createdAt
        })
      }
        ON CONFLICT (id) DO NOTHING RETURNING id
      `
      if (inserted.length > 0) yield* insertHanded(event.id, telling.handed)
    })

    return Store.of({
      facts: (change) =>
        Effect.flatMap(keyOf(change), (row) =>
          Effect.all({
            approvals: findApprovals(row),
            comments: findComments(row),
            replies: findReplies(row),
            resolved: ids("resolutions", row),
            outdated: ids("outdated", row),
            handed: findHanded(row),
            session: sessionOf(row),
            shipped: findShipped(row),
            pushes: findPushes(row),
            described: findDescribed(row).pipe(Effect.map((rows) => rows.map((row) => row.pr))),
            lastVisit: findVisit(row).pipe(Effect.map(Option.match({ onNone: () => null, onSome: (visit) => visit.page })))
          }).pipe(Effect.orDie)),
      approve: (change, approval) =>
        Effect.flatMap(keyOf(change), (key) =>
          sql`
            INSERT INTO marks ${sql.insert({ ...key, ...approval })}
            ON CONFLICT (branch, base, chunk) DO UPDATE SET hash = excluded.hash, head = excluded.head
          `.pipe(Effect.asVoid, Effect.orDie)),
      unapprove: (change, chunk) =>
        Effect.flatMap(keyOf(change), ({ branch, base }) =>
          sql`DELETE FROM marks WHERE branch = ${branch} AND base = ${base} AND chunk = ${chunk}`.pipe(
            Effect.asVoid,
            Effect.orDie
          )),
      comment: (change, comment) =>
        Effect.flatMap(keyOf(change), (row) =>
          sql`
          INSERT INTO comments ${
          sql.insert({
            id: comment.id,
            ...row,
            chunk: comment.chunk,
            path: comment.path,
            side: comment.range.side,
            first_line: comment.range.start,
            last_line: comment.range.end,
            commit_sha: comment.commit,
            lines: JSON.stringify(comment.lines),
            body: comment.body,
            created_at: comment.createdAt
          })
        }
          ON CONFLICT (id) DO NOTHING
        `.pipe(Effect.asVoid, Effect.orDie)),
      reply: (reply, answer) =>
        Effect.gen(function*() {
          const author = yield* Schema.encodeEffect(ReplyAuthorJson)(reply.author)
          yield* sql`
            INSERT INTO replies ${
            sql.insert({ id: reply.id, comment: reply.comment, author, body: reply.body, created_at: reply.createdAt })
          }
            ON CONFLICT (id) DO NOTHING
          `
          if (answer !== null) yield* insertTelling(answer)
        }).pipe(sql.withTransaction, Effect.orDie),
      chatMessages: (change) =>
        keyOf(change).pipe(Effect.flatMap(findChat), Effect.map((rows) => rows.map((row) => row.message)), Effect.orDie),
      chat: (change, message, telling) =>
        Effect.gen(function*() {
          yield* sql`
            INSERT INTO chat_messages ${
            sql.insert({ id: message.id, ...yield* keyOf(change), message: yield* Schema.encodeEffect(ChatMessageJson)(message) })
          }
            ON CONFLICT (id) DO NOTHING
          `
          if (telling !== null) yield* insertTelling(telling)
        }).pipe(sql.withTransaction, Effect.orDie),
      resolve: (comment) =>
        sql`INSERT INTO resolutions ${sql.insert({ comment })} ON CONFLICT (comment) DO NOTHING`.pipe(
          Effect.asVoid,
          Effect.orDie
        ),
      unresolve: (comment) =>
        sql`DELETE FROM resolutions WHERE comment = ${comment}`.pipe(Effect.asVoid, Effect.orDie),
      deleteComment: (comment) =>
        sql`INSERT INTO deletions ${sql.insert({ comment })} ON CONFLICT (comment) DO NOTHING`.pipe(
          Effect.asVoid,
          Effect.orDie
        ),
      outdate: (comments, head) => {
        const rows = comments.map((comment) => ({ comment, head }))
        if (!Arr.isArrayNonEmpty(rows)) return Effect.void
        return sql`INSERT INTO outdated ${sql.insert(rows)} ON CONFLICT (comment) DO NOTHING`.pipe(
          Effect.asVoid,
          Effect.orDie
        )
      },
      send: (change, send, handed, telling) =>
        Effect.gen(function*() {
          const inserted = yield* sql`
            INSERT INTO review_events ${sql.insert({ ...send, ...yield* keyOf(change), kind: "Send" })}
            ON CONFLICT (id) DO NOTHING RETURNING id
          `
          if (inserted.length === 0) return
          yield* insertHanded(send.id, handed)
          if (telling !== null) yield* insertTelling(telling)
        }).pipe(sql.withTransaction, Effect.orDie),
      openSession: (change, session) =>
        Effect.flatMap(keyOf(change), (row) =>
          sql`
            INSERT INTO sessions ${sql.insert({ id: session.id, ...row, agent: session.agent, created_at: session.createdAt })}
            ON CONFLICT (id) DO NOTHING
          `.pipe(Effect.asVoid, Effect.orDie)),
      tell: (telling) => insertTelling(telling).pipe(sql.withTransaction, Effect.orDie),
      deliver: (events) => {
        const rows = events.map((event) => ({ event }))
        if (!Arr.isArrayNonEmpty(rows)) return Effect.void
        return sql`INSERT INTO delivered ${sql.insert(rows)} ON CONFLICT (event) DO NOTHING`.pipe(
          Effect.asVoid,
          Effect.orDie
        )
      },
      plan: (change) => keyOf(change).pipe(Effect.flatMap(findPlan), Effect.orDie),
      savePlan: (change, fact) =>
        Effect.all([keyOf(change), Schema.encodeEffect(PlanJson)(fact.plan)]).pipe(
          Effect.flatMap(([row, plan]) =>
            sql`
              INSERT INTO plans ${sql.insert({ id: fact.id, ...row, head: fact.head, base_sha: fact.base, plan })}
              ON CONFLICT (id) DO NOTHING
            `
          ),
          Effect.asVoid,
          Effect.orDie
        ),
      diffSettings: findDiffSettings(undefined).pipe(
        Effect.map(Option.match({ onNone: () => defaultDiffSettings, onSome: (row) => row.value })),
        Effect.orDie
      ),
      setDiffSettings: (settings) =>
        Schema.encodeEffect(DiffSettingsJson)(settings).pipe(
          Effect.flatMap((value) => saveSetting("diff", value)),
          Effect.orDie
        ),
      visit: (change, page) =>
        Effect.all([keyOf(change), Schema.encodeEffect(PageJson)(page)]).pipe(
          Effect.flatMap(([row, json]) =>
            sql`
              INSERT INTO visits ${sql.insert({ ...row, page: json })}
              ON CONFLICT (branch, base) DO UPDATE SET page = excluded.page
            `
          ),
          Effect.asVoid,
          Effect.orDie
        ),
      ship: (change, shipped, pushed, at) =>
        Effect.gen(function*() {
          yield* sql`
            INSERT INTO prs ${
            sql.insert({
              id: shipped.id,
              ...yield* keyOf(change),
              number: shipped.number,
              url: shipped.url,
              head: shipped.head,
              chunk: shipped.chunk,
              created_at: at
            })
          }
            ON CONFLICT (id) DO NOTHING
          `
          yield* insertPush(pushed, at)
        }).pipe(sql.withTransaction, Effect.orDie),
      pushed: (pushes, at) =>
        Effect.forEach(pushes, (pushed) => insertPush(pushed, at), { discard: true }).pipe(sql.withTransaction, Effect.orDie),
      stackTool: Effect.map(repoShipSettings, (settings) => settings.tool),
      setStackTool: (tool) =>
        repoShipSettings.pipe(Effect.flatMap((settings) => saveShipSettings({ ...settings, tool })), Effect.orDie),
      shipSettings: (change) =>
        Effect.all({ repo: repoShipSettings, review: keyOf(change).pipe(Effect.flatMap(findTemplates), Effect.orDie) }).pipe(
          Effect.map(({ repo, review }) =>
            Option.match(review, {
              onNone: () => repo,
              onSome: (saved) => ({
                ...repo,
                branchTemplate: saved.branchTemplate,
                titleTemplate: saved.titleTemplate ?? repo.titleTemplate,
                instructions: saved.instructions ?? repo.instructions
              })
            })
          )
        ),
      setShipSettings: (change, settings) =>
        Effect.gen(function*() {
          yield* saveShipSettings(settings)
          const templates = {
            template: settings.branchTemplate,
            title_template: settings.titleTemplate,
            instructions: settings.instructions
          }
          yield* sql`
            INSERT INTO ship_templates ${sql.insert({ ...yield* keyOf(change), ...templates })}
            ON CONFLICT (branch, base) DO UPDATE SET
              template = excluded.template, title_template = excluded.title_template, instructions = excluded.instructions
          `
        }).pipe(sql.withTransaction, Effect.orDie),
      describe: (pr, at) =>
        sql`
          INSERT INTO pr_descriptions ${sql.insert({ pr, created_at: at })}
          ON CONFLICT (pr) DO UPDATE SET created_at = excluded.created_at
        `.pipe(Effect.asVoid, Effect.orDie),
      follow: (from, to) =>
        Effect.gen(function*() {
          const review = yield* keyOf(from)
          yield* sql`
            INSERT INTO review_moves ${sql.insert({ ...changeRow(to), review_branch: review.branch, review_base: review.base })}
            ON CONFLICT (branch, base) DO UPDATE SET review_branch = excluded.review_branch, review_base = excluded.review_base
          `
        }).pipe(Effect.orDie)
    })
  })

  static readonly layerAt = (filename: string) =>
    Layer.effect(Store, Store.make).pipe(
      Layer.provide(migrations.pipe(Layer.provideMerge(SqliteClient.layer({ filename })))),
      Layer.orDie
    )

  static readonly layer = Layer.unwrap(
    Effect.gen(function*() {
      const git = yield* Git
      const fs = yield* FileSystem.FileSystem
      const filename = join(yield* git.commonDir, "stackdiff", "review.db")
      yield* fs.makeDirectory(dirname(filename), { recursive: true })
      return Store.layerAt(filename)
    })
  )

  static readonly layerMemory = Store.layerAt(":memory:")
}
