import { Schema } from "effect"

export const FilePath = Schema.String.pipe(Schema.brand("FilePath"))
export type FilePath = typeof FilePath.Type

export const CommitSha = Schema.String.pipe(Schema.brand("CommitSha"))
export type CommitSha = typeof CommitSha.Type

export const ChunkId = Schema.String.pipe(Schema.brand("ChunkId"))
export type ChunkId = typeof ChunkId.Type

export const ContentHash = Schema.String.pipe(Schema.brand("ContentHash"))
export type ContentHash = typeof ContentHash.Type
