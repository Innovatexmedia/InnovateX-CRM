-- ============================================================
-- 053_account_pause.sql — "paused" (subscription ended) accounts,
-- and a guard on who may change an account's status.
--
--   - 'paused' joins account_approval_status_enum. The user can sign
--     in but only sees the renew-your-subscription screen.
--   - accounts.paused_at records when.
--   - Trigger: the accounts_update RLS policy (017) lets an account's
--     owner/admin update their own row, INCLUDING approval_status, so
--     a blocked account could simply re-approve itself from the
--     browser. Only server-side roles may change these columns now.
--
-- Run this BEFORE deploying the code that uses it. Idempotent.
-- ============================================================

ALTER TYPE account_approval_status_enum ADD VALUE IF NOT EXISTS 'paused';

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION guard_account_status_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND (
    NEW.approval_status  IS DISTINCT FROM OLD.approval_status OR
    NEW.approved_at      IS DISTINCT FROM OLD.approved_at OR
    NEW.approved_by      IS DISTINCT FROM OLD.approved_by OR
    NEW.suspended_at     IS DISTINCT FROM OLD.suspended_at OR
    NEW.suspended_reason IS DISTINCT FROM OLD.suspended_reason OR
    NEW.paused_at        IS DISTINCT FROM OLD.paused_at
  ) THEN
    RAISE EXCEPTION 'Account status can only be changed by a platform admin'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_account_status ON accounts;
CREATE TRIGGER guard_account_status BEFORE UPDATE ON accounts
  FOR EACH ROW EXECUTE FUNCTION guard_account_status_columns();
