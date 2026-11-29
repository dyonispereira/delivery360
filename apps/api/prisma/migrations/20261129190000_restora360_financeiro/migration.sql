UPDATE "financial_entries"
SET "counterparty" = 'Restora360',
    "description" = replace("description", 'Delivery360', 'Restora360')
WHERE "counterparty" = 'Delivery360'
  AND (
    ("source" = 'cardapio' AND ("external_key" LIKE 'order:%:coupon360' OR "external_key" LIKE 'order:%:platform'))
    OR ("source" = 'plataforma' AND "external_key" LIKE 'cominv:%:platform')
  );
