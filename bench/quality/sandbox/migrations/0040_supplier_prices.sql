CREATE TABLE supplier_prices (
  supplier_id text NOT NULL REFERENCES suppliers (id),
  sku text NOT NULL,
  price_cents integer NOT NULL,
  PRIMARY KEY (supplier_id, sku)
);
