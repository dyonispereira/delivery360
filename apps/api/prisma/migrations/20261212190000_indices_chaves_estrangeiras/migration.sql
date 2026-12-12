-- Índices nas chaves estrangeiras que crescem com o uso (itens e pagamentos do pedido, cardápio, financeiro, fidelidade).
-- Só cria índices: não muda nenhum dado. Em tabela grande, a criação segura gravações nela por alguns segundos.

-- CreateIndex
CREATE INDEX "absences_employee_id_idx" ON "absences"("employee_id");

-- CreateIndex
CREATE INDEX "account_manager_tenants_tenant_id_idx" ON "account_manager_tenants"("tenant_id");

-- CreateIndex
CREATE INDEX "audit_logs_user_id_idx" ON "audit_logs"("user_id");

-- CreateIndex
CREATE INDEX "cashback_transactions_customer_id_idx" ON "cashback_transactions"("customer_id");

-- CreateIndex
CREATE INDEX "counter_payments_tenant_id_idx" ON "counter_payments"("tenant_id");

-- CreateIndex
CREATE INDEX "customers_referred_by_id_idx" ON "customers"("referred_by_id");

-- CreateIndex
CREATE INDEX "domain_events_tenant_id_processed_at_created_at_idx" ON "domain_events"("tenant_id", "processed_at", "created_at");

-- CreateIndex
CREATE INDEX "financial_entries_account_id_idx" ON "financial_entries"("account_id");

-- CreateIndex
CREATE INDEX "loyalty_transactions_customer_id_idx" ON "loyalty_transactions"("customer_id");

-- CreateIndex
CREATE INDEX "memberships_tenant_id_idx" ON "memberships"("tenant_id");

-- CreateIndex
CREATE INDEX "option_groups_product_id_idx" ON "option_groups"("product_id");

-- CreateIndex
CREATE INDEX "options_group_id_idx" ON "options"("group_id");

-- CreateIndex
CREATE INDEX "order_item_options_order_item_id_idx" ON "order_item_options"("order_item_id");

-- CreateIndex
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");

-- CreateIndex
CREATE INDEX "orders_customer_id_idx" ON "orders"("customer_id");

-- CreateIndex
CREATE INDEX "orders_commission_invoice_id_idx" ON "orders"("commission_invoice_id");

-- CreateIndex
CREATE INDEX "orders_tenant_id_created_at_idx" ON "orders"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");

-- CreateIndex
CREATE INDEX "payroll_items_employee_id_idx" ON "payroll_items"("employee_id");

-- CreateIndex
CREATE INDEX "products_category_id_idx" ON "products"("category_id");

-- CreateIndex
CREATE INDEX "proposals_lead_id_idx" ON "proposals"("lead_id");

-- CreateIndex
CREATE INDEX "sales_charges_proposal_id_idx" ON "sales_charges"("proposal_id");

-- CreateIndex
CREATE INDEX "table_calls_table_id_idx" ON "table_calls"("table_id");

-- CreateIndex
CREATE INDEX "whatsapp_outbox_customer_id_idx" ON "whatsapp_outbox"("customer_id");

