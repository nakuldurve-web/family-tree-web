-- The address of the Google account's profile picture at the last Google sign-in, so the
-- app can show it to its owner and copy it into a tree when they ask. Only ever a Google
-- photo address (checked by the Worker, auth/google-photo.ts) and never sent to a client.
-- Personal data: erased with the identity row at account deletion. NULL until the next
-- Google sign-in of an identity linked before this migration.
ALTER TABLE user_identities ADD COLUMN picture_url TEXT CHECK (picture_url IS NULL OR length(picture_url) BETWEEN 9 AND 2048);
