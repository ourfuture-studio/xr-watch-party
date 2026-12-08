CREATE TABLE sessions (hash TEXT PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE rooms (name TEXT PRIMARY KEY NOT NULL, key_hash TEXT NOT NULL, creator_session TEXT NOT NULL, created_at INTEGER NOT NULL, video_id TEXT, video_playing INTEGER NOT NULL DEFAULT 0, video_t REAL NOT NULL DEFAULT 0, video_at REAL NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE grants (room TEXT NOT NULL REFERENCES rooms(name) ON DELETE CASCADE, session_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(room,session_hash));
--> statement-breakpoint
CREATE TABLE members (room TEXT NOT NULL REFERENCES rooms(name) ON DELETE CASCADE, id TEXT NOT NULL, session_hash TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, seat INTEGER NOT NULL CHECK(seat>=0 AND seat<8), mic INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL, PRIMARY KEY(room,id), UNIQUE(room,seat));
--> statement-breakpoint
CREATE TABLE titles (room TEXT NOT NULL REFERENCES rooms(name) ON DELETE CASCADE, video_id TEXT NOT NULL, title TEXT NOT NULL, PRIMARY KEY(room,video_id));
--> statement-breakpoint
CREATE TABLE logs (seq INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, room TEXT NOT NULL REFERENCES rooms(name) ON DELETE CASCADE, message TEXT NOT NULL, ts INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX logs_room_seq ON logs(room,seq);
--> statement-breakpoint
CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, room TEXT NOT NULL REFERENCES rooms(name) ON DELETE CASCADE, target TEXT, exclude_id TEXT, message TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX events_room_seq ON events(room,seq);
--> statement-breakpoint
CREATE TABLE rate_limits (bucket TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX sessions_expiry ON sessions(expires_at);
--> statement-breakpoint
CREATE INDEX grants_expiry ON grants(expires_at);
--> statement-breakpoint
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
--> statement-breakpoint
CREATE INDEX logs_expiry ON logs(ts);
--> statement-breakpoint
CREATE INDEX events_expiry ON events(created_at);
