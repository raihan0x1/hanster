# External Questionnaires

Use these rules and shapes when a **What I need from you** item or open decision requires an answer from someone other than the user (teammate, client, or vendor). Items the user can answer themselves stay normal frontier questions or prerequisite lines. Write one copy-pasteable message per recipient.

## Rules

- **Timing:** in fog mode (when a Decision Map exists), produce the questionnaire as soon as the blocking item appears instead of waiting for the Stop Point; outside fog mode, present it at the Stop Point.
- **Include:** who it is for; 1–3 sentences of context; numbered questions where each names what it unblocks (in fog mode, the Decision Map entry; outside fog mode, the blocked decision or **What I need from you** item), gives concrete options or the expected answer format, and states one recommendation with a short reason; and a needed-by date or milestone tied to the blocked decision.
- **When answers return:** in fog mode (when a Decision Map exists), name the Decision Map line each answer settles, move it from **Open decisions** to **Settled decisions** with the answer and who gave it, add new unknowns under **Fog**, and leave partial or missing answers in **Open decisions**. Outside fog mode, record returned answers in the Stop Point settled-decisions summary instead of creating a Decision Map — or, if answers arrive after the session has ended, in the Stop Point summary of the next compass session once it resumes. In both cases, flag any conflict with an already settled decision to the user rather than changing it silently.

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
