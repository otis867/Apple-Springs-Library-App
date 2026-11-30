-- Apple Books (the public iTunes Search API) as a third free source for ISBN lookups: publisher descriptions, genres
-- and large cover pictures. Only the ISBN is sent. Can be turned off in Settings.
INSERT OR IGNORE INTO settings (key, value) VALUES ('metadata_applebooks', 'true');
