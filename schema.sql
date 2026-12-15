PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY, type TEXT NOT NULL, capacity INTEGER NOT NULL,
    equipment TEXT NOT NULL, description TEXT NOT NULL, photo INTEGER NOT NULL, alt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    room_id INTEGER NOT NULL REFERENCES rooms(id), day TEXT NOT NULL,
    start INTEGER NOT NULL, finish INTEGER NOT NULL,
    CHECK(start>=9 AND finish<=18 AND start<finish)
);
CREATE INDEX IF NOT EXISTS booking_times ON bookings(room_id, day);
CREATE TRIGGER IF NOT EXISTS no_overlap BEFORE INSERT ON bookings
WHEN EXISTS(SELECT 1 FROM bookings WHERE room_id=NEW.room_id AND day=NEW.day
    AND start<NEW.finish AND finish>NEW.start)
BEGIN SELECT RAISE(ABORT,'overlap'); END;
CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
    message TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP
);
