# External Questionnaire Examples

Use these shapes when a **What I need from you** item or open decision requires an answer from someone other than the user. Write one message per recipient so the user can copy-paste and send it as is.

## Fog-mode example (with Decision Map)

```md
**For:** Finance Ops Lead
**Needed by:** Thursday EOD — unblocks **Invoice grace period** and **Tax receipt format** before we start the billing slice.

We are adding automated monthly invoices to the customer portal so renewals no longer require manual follow-up. Two billing rules need Finance sign-off before we build the invoice job.

1. **Late payment grace window** *(unblocks Decision Map: Invoice grace period)*
   When an automatic renewal charge fails, how many days should the account stay active before we pause access?
   - **A.** 7 days with retry on days 1, 3, and 6
   - **B.** 14 days with retry on days 1, 5, and 12
   - **Recommendation:** **A (7 days)** — matches our current manual follow-up window and limits unpaid usage.

2. **Tax ID placement on PDF receipts** *(unblocks Decision Map: Tax receipt format)*
   Please reply with the exact legal entity line and tax registration number format required on customer receipts (text string or sample header).
   - **Recommendation:** Use the same header currently printed on manual quarterly statements so both templates stay consistent.
```

## One-shot example (no map)

```md
**For:** Platform Security Lead
**Needed by:** Tuesday noon — unblocks **Webhook signing secret** before we wire the payment callback.

We are connecting Stripe webhooks to the checkout service. One external prerequisite needs Security sign-off before we configure staging.

1. **Staging webhook signing secret** *(unblocks What I need from you: Webhook signing secret)*
   Should we use a shared staging secret from Vault or generate a per-environment secret? Reply with **A**, **B**, or the Vault path.
   - **A.** Shared staging secret from Vault
   - **B.** Dedicated per-environment secret
   - **Recommendation:** **B (dedicated secret)** — keeps staging rotation independent from other environments.
```
