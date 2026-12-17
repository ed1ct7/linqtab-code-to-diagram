-- Accounts table
CREATE TABLE IF NOT EXISTS "public"."accounts" (
  "id" BIGINT PRIMARY KEY,
  "handle" TEXT NOT NULL
);

CREATE TABLE invoices (
  id BIGINT PRIMARY KEY,
  account_id BIGINT REFERENCES public.accounts (id),
  amount INTEGER NOT NULL
);

CREATE TABLE invoice_items (
  invoice_id BIGINT NOT NULL,
  sku TEXT NOT NULL,
  PRIMARY KEY (invoice_id, sku)
);

ALTER TABLE invoice_items
  ADD CONSTRAINT fk_invoice_items_invoice
  FOREIGN KEY (invoice_id) REFERENCES invoices (id);
