-- ============================================================
-- 054 — WhatsApp Business app coexistence
--
-- Lets a client connect a number that is already on the WhatsApp
-- Business app (Meta "Coexistence"). Additive only: new nullable /
-- defaulted columns, so it is safe to run on a live database and rows
-- created before this migration behave exactly as before.
--
-- whatsapp_config
--   is_coexistence                  — the number is used by BOTH the
--                                     Business app and the Cloud API.
--   coexistence_onboarded_at        — when onboarding finished. Meta
--                                     disconnects the number if the SMB
--                                     App Data sync is not requested
--                                     within 24 hours of this moment.
--   coexistence_contacts_*          — the smb_app_state_sync request
--                                     (contacts). Each sync can run ONCE,
--                                     so the request id doubles as a
--                                     "do not run again" marker.
--   coexistence_history_*           — the history request, its latest
--                                     webhook-reported status/progress.
--   coexistence_sync_error          — last reason a sync request or the
--                                     history import failed / was
--                                     declined, shown in Settings.
--   coexistence_disconnect_reason   — why Meta reported the number
--                                     offboarded / the partner removed.
--
-- messages
--   source — where the row came from when it did NOT originate in the
--            CRM: 'business_app' (typed on the phone, via the
--            smb_message_echoes webhook) or 'history_sync' (imported
--            through the history webhook). NULL for everything else.
-- ============================================================

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS is_coexistence BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS coexistence_onboarded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS coexistence_contacts_request_id TEXT,
  ADD COLUMN IF NOT EXISTS coexistence_contacts_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS coexistence_history_request_id TEXT,
  ADD COLUMN IF NOT EXISTS coexistence_history_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS coexistence_history_status TEXT
    CHECK (coexistence_history_status IN ('requested', 'in_progress', 'complete', 'declined')),
  ADD COLUMN IF NOT EXISTS coexistence_history_progress INTEGER,
  ADD COLUMN IF NOT EXISTS coexistence_sync_error TEXT,
  ADD COLUMN IF NOT EXISTS coexistence_disconnect_reason TEXT;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS source TEXT;

COMMENT ON COLUMN whatsapp_config.is_coexistence IS
  'True when the number is shared between the WhatsApp Business app and the Cloud API (Coexistence).';
COMMENT ON COLUMN whatsapp_config.coexistence_onboarded_at IS
  'When Business app onboarding finished; the SMB App Data syncs must be requested within 24h.';
COMMENT ON COLUMN messages.source IS
  'business_app | history_sync for messages that did not originate in the CRM; NULL otherwise.';
