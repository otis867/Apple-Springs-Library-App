-- Store barcodes (UPC / EAN product codes) printed on some paperbacks instead of an ISBN barcode.
-- Learned once per book, then scanning the store barcode finds the book (add copy, check out, return).
ALTER TABLE editions ADD COLUMN upc TEXT;
CREATE INDEX idx_editions_upc ON editions(upc);
