-- The migration runner applies this file and its ledger entry in one transaction.
ALTER TABLE users
  ALTER COLUMN phone DROP NOT NULL,
  ADD COLUMN contact_phone TEXT
    CONSTRAINT users_contact_phone_format CHECK (contact_phone ~ '^\+[1-9][0-9]{6,14}$');
