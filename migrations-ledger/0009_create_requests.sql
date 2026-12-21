-- Create requests that carried an Idempotency-Key. A browser can send the same POST again on its own when a
-- connection drops after the server received it, and an operator may submit a form again after an uncertain
-- outcome. The key is written in the same batch as the row it creates, so a repeat fails the primary key and
-- creates nothing: the server answers it from this row instead. Only the body's hash is kept, never the body.
-- Rows are removed with their workspace.
CREATE TABLE create_requests (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 16 AND 128 AND request_key NOT GLOB '*[^A-Za-z0-9_-]*'),
  kind TEXT NOT NULL CHECK (kind IN ('obligation', 'agent')),
  body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
  result_id TEXT NOT NULL CHECK (length(result_id) = 36),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, request_key)
);
