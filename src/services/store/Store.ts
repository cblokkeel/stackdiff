import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-bun"
import { Array as Arr, Context, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { dirname, join } from "node:path"
import { Comment, LineRange, Reply } from "../../domain/comments"
import { type ChunkId, CommentId, type CommitSha } from "../../domain/ids"
import { PlanFact, PlanJson } from "../../domain/plan"
import { type Change, defaultDiffSettings, DiffSettings, Mark, ReviewEvent, type ReviewFacts } from "../../domain/review"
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
    })
  })
})

const ChangeRow = Schema.Struct({ branch: Schema.String, base: Schema.String })

const changeRow = (change: Change) => ({ branch: change.branch ?? "", base: change.base })

const DiffSettingsJson = Schema.fromJsonString(DiffSettings)

const CommentRow = Schema.Struct({
  ...Comment.fields,
  range: Schema.fromJsonString(LineRange),
  lines: Schema.fromJsonString(Comment.fields.lines)
})

const IdRow = Schema.Struct({ id: CommentId })

const PlanRow = Schema.Struct({ ...PlanFact.fields, plan: PlanJson })

type Send = Extract<ReviewEvent, { _tag: "Send" }>
type Approval = Extract<ReviewEvent, { _tag: "Approval" }>

export class Store extends Context.Service<Store, {
  readonly facts: (change: Change) => Effect.Effect<ReviewFacts>
  readonly mark: (change: Change, mark: Mark) => Effect.Effect<void>
  readonly unmark: (change: Change, chunk: ChunkId) => Effect.Effect<void>
  readonly comment: (change: Change, comment: Comment) => Effect.Effect<void>
  readonly reply: (reply: Reply) => Effect.Effect<void>
  readonly resolve: (comment: CommentId) => Effect.Effect<void>
  readonly unresolve: (comment: CommentId) => Effect.Effect<void>
  readonly outdate: (comments: ReadonlyArray<CommentId>, head: CommitSha) => Effect.Effect<void>
  readonly send: (change: Change, send: Send, comments: ReadonlyArray<CommentId>) => Effect.Effect<void>
  readonly approve: (change: Change, approval: Approval) => Effect.Effect<void>
  readonly plan: (change: Change) => Effect.Effect<Option.Option<PlanFact>>
  readonly savePlan: (change: Change, plan: PlanFact) => Effect.Effect<void>
  readonly diffSettings: Effect.Effect<DiffSettings>
  readonly setDiffSettings: (settings: DiffSettings) => Effect.Effect<void>
}>()("stackdiff/services/Store") {
  private static readonly make = Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient

    const findMarks = SqlSchema.findAll({
      Request: ChangeRow,
      Result: Mark,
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
          FROM comments WHERE branch = ${branch} AND base = ${base} ORDER BY rowid
        `
    })

    const findReplies = SqlSchema.findAll({
      Request: ChangeRow,
      Result: Reply,
      execute: ({ branch, base }) =>
        sql`
          SELECT replies.id, replies.comment, replies.body, replies.created_at AS createdAt
          FROM replies JOIN comments ON comments.id = replies.comment
          WHERE comments.branch = ${branch} AND comments.base = ${base} ORDER BY replies.rowid
        `
    })

    const commentIdsIn = (table: "resolutions" | "outdated" | "sent") =>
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
    const ids = (table: "resolutions" | "outdated" | "sent", change: typeof ChangeRow.Type) =>
      commentIdsIn(table)(change).pipe(Effect.map((rows) => rows.map((row) => row.id)))

    const findEvents = SqlSchema.findAll({
      Request: ChangeRow,
      Result: ReviewEvent,
      execute: ({ branch, base }) =>
        sql`
          SELECT kind AS _tag, id, head, content, summary
          FROM review_events WHERE branch = ${branch} AND base = ${base} ORDER BY rowid
        `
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

    const findDiffSettings = SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: Schema.Struct({ value: DiffSettingsJson }),
      execute: () => sql`SELECT value FROM settings WHERE name = 'diff'`
    })

    const insertEvent = (change: Change, event: ReviewEvent) =>
      sql`
        INSERT INTO review_events ${
        sql.insert({
          id: event.id,
          ...changeRow(change),
          kind: event._tag,
          head: event.head,
          content: event.content,
          summary: event.summary
        })
      }
        ON CONFLICT (id) DO NOTHING RETURNING id
      `

    return Store.of({
      facts: (change) => {
        const row = changeRow(change)
        return Effect.all({
          marks: findMarks(row),
          comments: findComments(row),
          replies: findReplies(row),
          resolved: ids("resolutions", row),
          outdated: ids("outdated", row),
          sent: ids("sent", row),
          events: findEvents(row)
        }).pipe(Effect.orDie)
      },
      mark: (change, mark) =>
        sql`
          INSERT INTO marks ${sql.insert({ ...changeRow(change), ...mark })}
          ON CONFLICT (branch, base, chunk) DO UPDATE SET hash = excluded.hash, head = excluded.head
        `.pipe(Effect.asVoid, Effect.orDie),
      unmark: (change, chunk) => {
        const { branch, base } = changeRow(change)
        return sql`DELETE FROM marks WHERE branch = ${branch} AND base = ${base} AND chunk = ${chunk}`.pipe(
          Effect.asVoid,
          Effect.orDie
        )
      },
      comment: (change, comment) =>
        sql`
          INSERT INTO comments ${
          sql.insert({
            id: comment.id,
            ...changeRow(change),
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
        `.pipe(Effect.asVoid, Effect.orDie),
      reply: (reply) =>
        sql`
          INSERT INTO replies ${
          sql.insert({ id: reply.id, comment: reply.comment, body: reply.body, created_at: reply.createdAt })
        }
          ON CONFLICT (id) DO NOTHING
        `.pipe(Effect.asVoid, Effect.orDie),
      resolve: (comment) =>
        sql`INSERT INTO resolutions ${sql.insert({ comment })} ON CONFLICT (comment) DO NOTHING`.pipe(
          Effect.asVoid,
          Effect.orDie
        ),
      unresolve: (comment) =>
        sql`DELETE FROM resolutions WHERE comment = ${comment}`.pipe(Effect.asVoid, Effect.orDie),
      outdate: (comments, head) => {
        const rows = comments.map((comment) => ({ comment, head }))
        if (!Arr.isArrayNonEmpty(rows)) return Effect.void
        return sql`INSERT INTO outdated ${sql.insert(rows)} ON CONFLICT (comment) DO NOTHING`.pipe(
          Effect.asVoid,
          Effect.orDie
        )
      },
      send: (change, send, comments) =>
        Effect.gen(function*() {
          const inserted = yield* insertEvent(change, send)
          const rows = comments.map((comment) => ({ comment, send: send.id }))
          if (inserted.length === 0 || !Arr.isArrayNonEmpty(rows)) return
          yield* sql`INSERT INTO sent ${sql.insert(rows)} ON CONFLICT (comment) DO NOTHING`
        }).pipe(sql.withTransaction, Effect.orDie),
      approve: (change, approval) => insertEvent(change, approval).pipe(Effect.asVoid, Effect.orDie),
      plan: (change) => findPlan(changeRow(change)).pipe(Effect.orDie),
      savePlan: (change, fact) =>
        Schema.encodeEffect(PlanJson)(fact.plan).pipe(
          Effect.flatMap((plan) =>
            sql`
              INSERT INTO plans ${sql.insert({ id: fact.id, ...changeRow(change), head: fact.head, base_sha: fact.base, plan })}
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
          Effect.flatMap((value) =>
            sql`
              INSERT INTO settings ${sql.insert({ name: "diff", value })}
              ON CONFLICT (name) DO UPDATE SET value = excluded.value
            `
          ),
          Effect.asVoid,
          Effect.orDie
        )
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
