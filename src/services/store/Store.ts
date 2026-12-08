import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-bun"
import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { dirname, join } from "node:path"
import { ChunkId } from "../../domain/ids"
import { type Change, defaultDiffSettings, DiffSettings, Mark } from "../../domain/review"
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
    })
  })
})

const ChangeRow = Schema.Struct({ branch: Schema.String, base: Schema.String })

const changeRow = (change: Change) => ({ branch: change.branch ?? "", base: change.base })

const DiffSettingsJson = Schema.fromJsonString(DiffSettings)

export class Store extends Context.Service<Store, {
  readonly marks: (change: Change) => Effect.Effect<ReadonlyArray<Mark>>
  readonly mark: (change: Change, mark: Mark) => Effect.Effect<void>
  readonly unmark: (change: Change, chunk: ChunkId) => Effect.Effect<void>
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

    const findDiffSettings = SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: Schema.Struct({ value: DiffSettingsJson }),
      execute: () => sql`SELECT value FROM settings WHERE name = 'diff'`
    })

    return Store.of({
      marks: (change) => findMarks(changeRow(change)).pipe(Effect.orDie),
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
