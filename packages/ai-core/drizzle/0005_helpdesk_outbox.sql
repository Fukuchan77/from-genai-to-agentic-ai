-- Pseudo mailbox for approved help-desk replies; nothing is sent outside. A reply is deleted with
-- its ticket (ON DELETE CASCADE) because the ticket store's reset deletes every ticket, and a
-- reply that already exists must not make that fail. approval_id is the approval request that
-- allowed the reply, kept to match the audit log. No column has a default (see 0002).
CREATE TABLE helpdesk_outbox (
	id uuid PRIMARY KEY,
	ticket_id text NOT NULL REFERENCES helpdesk_tickets (id) ON DELETE CASCADE,
	body text NOT NULL,
	approval_id text NOT NULL,
	sent_at timestamptz NOT NULL
);
