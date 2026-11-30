-- Shelves can say which genres go on them (a shelf may hold several genres; a genre may fill several shelves).
-- A book whose genre isn't one of its shelf's genres is pointed out as possibly on the wrong shelf. A shelf with no
-- genres takes any book. Staff can say a copy "belongs here" to stop the warning for it (until it's moved).
CREATE TABLE shelf_genres (
    shelf_id  INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
    genre_id  INTEGER NOT NULL REFERENCES genres(id),
    PRIMARY KEY (shelf_id, genre_id)
);
CREATE INDEX idx_shelf_genres_genre ON shelf_genres(genre_id);
ALTER TABLE copies ADD COLUMN shelf_ok INTEGER NOT NULL DEFAULT 0;
