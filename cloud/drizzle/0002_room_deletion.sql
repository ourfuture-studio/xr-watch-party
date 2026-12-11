ALTER TABLE rooms ADD COLUMN creator_key_hash TEXT;
--> statement-breakpoint
CREATE TABLE deleted_rooms (name TEXT PRIMARY KEY NOT NULL, deleted_at INTEGER NOT NULL);
