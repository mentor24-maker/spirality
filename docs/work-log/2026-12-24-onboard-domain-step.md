## 2026-12-24 — Add a domain step to the onboarding wizard

The setup wizard now has a place for a project's web address. When Dane answers
a domain he already owns (blank still means none), the wizard attaches it to the
project's Vercel project, reads it back, and prints the exact records to set
where the domain is registered. It then looks the domain up and only calls the
step done once the records are set and point at Vercel. Until then the run
stops with the records listed, and a rerun after Dane has set them carries on.

It never buys, renews or transfers a domain and never changes anything at the
registrar: buying is Dane's billing screen, setting the records is his browser
login. A domain that already sits on another Vercel project is refused by that
project's name, and nothing is moved. A text that is not a plain domain name
is refused when the answers are read. The look page gains a Domain row, and the
onboarding checklist gains a section on the step.
