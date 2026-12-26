ALTER TABLE drawing_files ADD COLUMN storage_cleanup_due_at timestamptz;

UPDATE drawing_files
SET storage_cleanup_due_at = NOW()
WHERE status = 'orphaned';

CREATE INDEX drawing_files_storage_cleanup_due_idx
    ON drawing_files (storage_cleanup_due_at, id)
    WHERE status = 'orphaned' AND storage_cleanup_due_at IS NOT NULL;
