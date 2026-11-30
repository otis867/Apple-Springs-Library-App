-- Shelves are now for books, not genres: each physical copy can be placed on a shelf (Quick add fills one shelf
-- after another). A copy's free-text location stays as a fallback for copies that aren't on a shelf.
ALTER TABLE copies ADD COLUMN shelf_id INTEGER REFERENCES shelves(id);
CREATE INDEX idx_copies_shelf ON copies(shelf_id);
-- Genre shelves are retired (the column stays, unused).
UPDATE genres SET shelf_id = NULL;
-- Copies whose typed location is exactly a shelf's name are placed on that shelf.
UPDATE copies SET shelf_id = (SELECT s.id FROM shelves s WHERE s.name = trim(copies.shelf_location))
 WHERE shelf_location IS NOT NULL AND EXISTS (SELECT 1 FROM shelves s WHERE s.name = trim(copies.shelf_location));
