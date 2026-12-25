CREATE INDEX "sale_lines_offer_idx" ON "sale_lines" USING btree ("offer_id");--> statement-breakpoint
CREATE INDEX "stock_movements_operation_idx" ON "stock_movements" USING btree ("operation_id");