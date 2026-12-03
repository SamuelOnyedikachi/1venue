-- Page setup per file (docs and sheets): paper size, orientation and margins as JSON. NULL = A4 portrait, Normal margins.
ALTER TABLE project_files ADD COLUMN IF NOT EXISTS page_setup TEXT;
