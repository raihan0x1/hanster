# External Questionnaire Example

Use this shape when a **What I need from you** item or open decision requires an answer from someone other than the user. Write one message per recipient so the user can copy-paste and send it as is.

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
