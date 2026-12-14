-- Serialize area checks with other inserts and reactivations on the same order.
CREATE OR REPLACE FUNCTION public.check_site_area() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  contracted numeric;
  allocated numeric;
BEGIN
  IF NEW.status = 'cancelled' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'cancelled'
    AND NEW.area_sqft IS NOT DISTINCT FROM OLD.area_sqft
    AND NEW.order_id = OLD.order_id THEN RETURN NEW; END IF;
  SELECT contract_area_sqft INTO contracted FROM public.orders
    WHERE id = NEW.order_id FOR UPDATE;
  IF contracted IS NOT NULL THEN
    SELECT COALESCE(sum(area_sqft),0) INTO allocated FROM public.order_locations
      WHERE order_id = NEW.order_id AND id <> NEW.id AND status <> 'cancelled';
    IF allocated + NEW.area_sqft > contracted THEN
      RAISE EXCEPTION 'Site area exceeds the remaining contracted square feet.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER trg_check_site_area
  BEFORE INSERT OR UPDATE OF order_id, area_sqft, status ON public.order_locations
  FOR EACH ROW EXECUTE FUNCTION public.check_site_area();

-- A payment against an invoiced order must update its invoice in the same transaction.
CREATE OR REPLACE FUNCTION public.check_receipt_invoice() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  invoice_ids uuid[];
BEGIN
  IF NEW.invoice_id IS NOT NULL OR NEW.order_id IS NULL THEN RETURN NEW; END IF;
  SELECT array_agg(id) INTO invoice_ids FROM public.invoices
    WHERE order_id=NEW.order_id AND status <> 'cancelled' AND amount_paid < total_amount;
  IF cardinality(invoice_ids) > 1 THEN
    RAISE EXCEPTION 'Multiple invoices are open. Record the receipt on the matching invoice in Finance.';
  ELSIF cardinality(invoice_ids) = 1 THEN
    UPDATE public.invoices SET amount_paid=amount_paid+NEW.amount,
      status=CASE WHEN amount_paid+NEW.amount=total_amount THEN 'paid' ELSE 'partially_paid' END,
      updated_at=now()
    WHERE id=invoice_ids[1] AND status <> 'cancelled' AND amount_paid+NEW.amount <= total_amount;
    IF NOT FOUND THEN RAISE EXCEPTION 'Receipt exceeds the open invoice balance. Check Finance.'; END IF;
    NEW.invoice_id := invoice_ids[1];
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER trg_check_receipt_invoice BEFORE INSERT ON public.customer_payments
  FOR EACH ROW EXECUTE FUNCTION public.check_receipt_invoice();

-- Replay protection for direct receipts and subcontract payouts. The claim and
-- ledger function execute in one statement, so rejected attempts can be corrected.
CREATE TABLE IF NOT EXISTS public.payment_submissions (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES public.app_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Recheck the credit read by the invoice editor under the same order lock
-- used by record_company_work_receipt. Reject a stale balance before writing.
CREATE OR REPLACE FUNCTION public.check_invoice_credit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  advance_credit numeric;
  current_credit numeric;
BEGIN
  SELECT advance_received INTO advance_credit FROM public.orders
    WHERE id=NEW.order_id AND customer_id=NEW.customer_id AND status <> 'cancelled' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found or cancelled.'; END IF;
  SELECT CASE WHEN count(*)=0 THEN advance_credit
    ELSE COALESCE(sum(amount) FILTER (WHERE invoice_id IS NULL),0) END
    INTO current_credit FROM public.customer_payments WHERE order_id=NEW.order_id;
  IF current_credit <> NEW.amount_paid OR current_credit > NEW.total_amount THEN
    RAISE EXCEPTION 'Receipts changed. Reload the work order before invoicing.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER trg_check_invoice_credit BEFORE INSERT ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.check_invoice_credit();
