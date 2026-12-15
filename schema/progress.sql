-- progress.db schema v2. Run on a NEW SQLite database with foreign_keys=ON.
-- Content IDs are cross-file references and are checked by the application.
PRAGMA foreign_keys=ON;
PRAGMA user_version=2;
BEGIN;
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE word_progress (
 meaning_id INTEGER PRIMARY KEY CHECK(meaning_id>0), word_id INTEGER NOT NULL CHECK(word_id>0),
 status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','learning','familiar','known','reinforcing','mastered')),
 mastery_score REAL NOT NULL DEFAULT 0 CHECK(mastery_score BETWEEN 0 AND 100),
 stage INTEGER NOT NULL DEFAULT 0 CHECK(stage BETWEEN 0 AND 5),
 correct_count INTEGER NOT NULL DEFAULT 0 CHECK(correct_count>=0), incorrect_count INTEGER NOT NULL DEFAULT 0 CHECK(incorrect_count>=0),
 consecutive_correct INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_correct>=0), review_count INTEGER NOT NULL DEFAULT 0 CHECK(review_count>=0),
 interval_days REAL NOT NULL DEFAULT 0 CHECK(interval_days>=0),
 first_seen INTEGER, last_review INTEGER, next_review INTEGER,
 lapse_count INTEGER NOT NULL DEFAULT 0 CHECK(lapse_count>=0),
 recognition_score REAL CHECK(recognition_score BETWEEN 0 AND 100),
 relation_score REAL CHECK(relation_score BETWEEN 0 AND 100), context_score REAL CHECK(context_score BETWEEN 0 AND 100),
 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
);
CREATE TABLE exam_review_schedule (
 meaning_id INTEGER PRIMARY KEY REFERENCES word_progress(meaning_id) ON DELETE CASCADE,
 exam_date TEXT NOT NULL, next_review INTEGER, interval_hours REAL CHECK(interval_hours>=0),
 stage INTEGER NOT NULL DEFAULT 0 CHECK(stage>=0), updated_at INTEGER NOT NULL CHECK(updated_at>=0)
);
CREATE TABLE study_sessions (
 id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('permanent','exam','free','quick_test')),
 method TEXT, start_at INTEGER NOT NULL CHECK(start_at>=0), end_at INTEGER,
 active_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK(active_duration_ms>=0),
 status TEXT NOT NULL CHECK(status IN ('active','paused','completed','abandoned')),
 session_state_json TEXT NOT NULL DEFAULT '{}', CHECK(end_at IS NULL OR end_at>=start_at)
);
CREATE TABLE review_history (
 id TEXT PRIMARY KEY, meaning_id INTEGER NOT NULL CHECK(meaning_id>0), word_id INTEGER NOT NULL CHECK(word_id>0),
 session_id TEXT REFERENCES study_sessions(id), mode TEXT NOT NULL CHECK(mode IN ('permanent','exam','free','quick_test')),
 method TEXT NOT NULL, reviewed_at INTEGER NOT NULL CHECK(reviewed_at>=0),
 result TEXT NOT NULL CHECK(result IN ('known','hard','unknown','correct','incorrect','skipped')),
 is_correct INTEGER CHECK(is_correct IN (0,1)), duration_ms INTEGER CHECK(duration_ms>=0),
 question_history_id TEXT UNIQUE,
 selected_meaning_id INTEGER, score_before REAL CHECK(score_before BETWEEN 0 AND 100),
 score_after REAL CHECK(score_after BETWEEN 0 AND 100), due_before INTEGER, due_after INTEGER,
 content_version TEXT NOT NULL, UNIQUE(session_id,meaning_id,reviewed_at,method),
 CHECK((result='correct' AND is_correct=1) OR (result='incorrect' AND is_correct=0)
       OR (result IN ('known','hard','unknown','skipped') AND is_correct IS NULL)),
 FOREIGN KEY(question_history_id,meaning_id) REFERENCES question_history(id,meaning_id)
);
CREATE TABLE favorites (word_id INTEGER PRIMARY KEY CHECK(word_id>0), added_at INTEGER NOT NULL CHECK(added_at>=0));
CREATE TABLE custom_lists (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL CHECK(created_at>=0),
 updated_at INTEGER NOT NULL CHECK(updated_at>=created_at), CHECK(length(trim(name))>0)
);
CREATE TABLE custom_list_items (
 list_id TEXT NOT NULL REFERENCES custom_lists(id) ON DELETE CASCADE, meaning_id INTEGER NOT NULL CHECK(meaning_id>0),
 added_at INTEGER NOT NULL CHECK(added_at>=0), PRIMARY KEY(list_id,meaning_id)
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
CREATE TABLE question_history (
 id TEXT PRIMARY KEY, session_id TEXT REFERENCES study_sessions(id), meaning_id INTEGER NOT NULL CHECK(meaning_id>0),
 question_type TEXT NOT NULL, question_fingerprint TEXT NOT NULL, question_payload_json TEXT NOT NULL,
 shown_at INTEGER NOT NULL CHECK(shown_at>=0), answered_at INTEGER, answer_result TEXT CHECK(answer_result IN ('correct','incorrect','skipped')),
 CHECK(answered_at IS NULL OR answered_at>=shown_at),
 CHECK((answered_at IS NULL AND answer_result IS NULL) OR (answered_at IS NOT NULL AND answer_result IS NOT NULL))
);
CREATE UNIQUE INDEX uq_question_history_meaning ON question_history(id,meaning_id);
CREATE TABLE user_confusions (
 target_meaning_id INTEGER NOT NULL CHECK(target_meaning_id>0), selected_meaning_id INTEGER NOT NULL CHECK(selected_meaning_id>0),
 wrong_count INTEGER NOT NULL DEFAULT 1 CHECK(wrong_count>0), first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
 PRIMARY KEY(target_meaning_id,selected_meaning_id), CHECK(target_meaning_id<>selected_meaning_id), CHECK(last_seen>=first_seen)
);
CREATE TABLE game_records (
 id TEXT PRIMARY KEY, session_id TEXT REFERENCES study_sessions(id), game_type TEXT NOT NULL,
 score INTEGER NOT NULL DEFAULT 0 CHECK(score>=0), best_streak INTEGER NOT NULL DEFAULT 0 CHECK(best_streak>=0),
 correct_count INTEGER NOT NULL DEFAULT 0 CHECK(correct_count>=0), incorrect_count INTEGER NOT NULL DEFAULT 0 CHECK(incorrect_count>=0),
 duration_ms INTEGER NOT NULL DEFAULT 0 CHECK(duration_ms>=0), ended_at INTEGER NOT NULL CHECK(ended_at>=0)
);
CREATE TABLE achievements (achievement_key TEXT PRIMARY KEY, unlocked_at INTEGER NOT NULL CHECK(unlocked_at>=0));
CREATE TABLE daily_stats (
 local_date TEXT PRIMARY KEY, active_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK(active_duration_ms>=0),
 new_meaning_count INTEGER NOT NULL DEFAULT 0 CHECK(new_meaning_count>=0), review_count INTEGER NOT NULL DEFAULT 0 CHECK(review_count>=0),
 correct_count INTEGER NOT NULL DEFAULT 0 CHECK(correct_count>=0), incorrect_count INTEGER NOT NULL DEFAULT 0 CHECK(incorrect_count>=0),
 content_version TEXT NOT NULL
);
CREATE TABLE recovery_snapshots (
 id TEXT PRIMARY KEY, created_at INTEGER NOT NULL CHECK(created_at>=0),
 reason TEXT NOT NULL CHECK(reason IN ('migration','restore','manual')),
 schema_version INTEGER NOT NULL CHECK(schema_version>0), content_version TEXT NOT NULL,
 sha256 TEXT NOT NULL CHECK(length(sha256)=64), storage_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL CHECK(status IN ('available','restored','expired'))
);
CREATE TABLE content_id_archive (
 entity_type TEXT NOT NULL CHECK(entity_type IN ('word','meaning')),
 old_id INTEGER NOT NULL CHECK(old_id>0), transition_type TEXT NOT NULL CHECK(transition_type IN ('split','merge','retired')),
 archived_at INTEGER NOT NULL CHECK(archived_at>=0), last_content_version TEXT NOT NULL,
 notes TEXT, PRIMARY KEY(entity_type,old_id)
);
CREATE INDEX idx_progress_due ON word_progress(next_review);
CREATE INDEX idx_progress_word ON word_progress(word_id);
CREATE INDEX idx_exam_due ON exam_review_schedule(next_review);
CREATE INDEX idx_review_meaning_time ON review_history(meaning_id,reviewed_at);
CREATE INDEX idx_review_time ON review_history(reviewed_at);
CREATE INDEX idx_question_session_time ON question_history(session_id,shown_at);
COMMIT;
