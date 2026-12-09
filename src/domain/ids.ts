import { Schema } from "effect"

export const FilePath = Schema.String.pipe(Schema.brand("FilePath"))
export type FilePath = typeof FilePath.Type

export const CommitSha = Schema.String.pipe(Schema.brand("CommitSha"))
export type CommitSha = typeof CommitSha.Type

export const ChunkId = Schema.String.pipe(Schema.brand("ChunkId"))
export type ChunkId = typeof ChunkId.Type

export const ContentHash = Schema.String.pipe(Schema.brand("ContentHash"))
export type ContentHash = typeof ContentHash.Type

export const CommentId = Schema.String.pipe(Schema.brand("CommentId"))
export type CommentId = typeof CommentId.Type

export const ReplyId = Schema.String.pipe(Schema.brand("ReplyId"))
export type ReplyId = typeof ReplyId.Type

export const SendId = Schema.String.pipe(Schema.brand("SendId"))
export type SendId = typeof SendId.Type

export const ApprovalId = Schema.String.pipe(Schema.brand("ApprovalId"))
export type ApprovalId = typeof ApprovalId.Type

export const PlanId = Schema.String.pipe(Schema.brand("PlanId"))
export type PlanId = typeof PlanId.Type

export const SessionId = Schema.String.pipe(Schema.brand("SessionId"))
export type SessionId = typeof SessionId.Type

export const EventId = Schema.String.pipe(Schema.brand("EventId"))
export type EventId = typeof EventId.Type

export const PrNumber = Schema.Int.pipe(Schema.brand("PrNumber"))
export type PrNumber = typeof PrNumber.Type

export const ShipId = Schema.String.pipe(Schema.brand("ShipId"))
export type ShipId = typeof ShipId.Type

export const PushId = Schema.String.pipe(Schema.brand("PushId"))
export type PushId = typeof PushId.Type

export const MessageId = Schema.String.pipe(Schema.brand("MessageId"))
export type MessageId = typeof MessageId.Type
